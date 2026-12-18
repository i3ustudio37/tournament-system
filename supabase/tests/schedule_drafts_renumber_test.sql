-- #185 S2: renumbering, conflicts and applying published schedule drafts.
begin;
select plan(104);
set local timezone = 'UTC';

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('18520000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.rpc(statement text, actor integer default 1, marked_event integer default null)
returns jsonb language plpgsql as $$
declare reply jsonb;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.id(actor)::text, true);
  perform set_config('private.schedule_revision_markers', coalesce(pg_temp.id(marked_event)::text, ''), true);
  set local role authenticated;
  execute statement into reply;
  reset role;
  return reply;
end;
$$;

create function pg_temp.event(event integer, published boolean default true)
returns void language plpgsql as $$
begin
  insert into public.tournaments (id, owner_id, name, public_slug)
  values (pg_temp.id(event), pg_temp.id(1), 'Renumber fixture', '185-s2-tap-' || event);
  if published then
    update public.tournaments set published_at = '2026-12-11T00:00:00Z'
    where id = pg_temp.id(event);
  end if;
end;
$$;

create function pg_temp.details(event integer, d integer, s integer)
returns void language plpgsql as $$
begin
  insert into public.divisions (id, tournament_id, name, division_order)
  values (pg_temp.id(d), pg_temp.id(event), 'Division ' || d, d);
  insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
  values (pg_temp.id(s), pg_temp.id(event), pg_temp.id(d), 1, 'Round robin', 'round_robin',
    '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
  insert into public.division_days (tournament_id, division_id, event_day_id)
  select tournament_id, pg_temp.id(d), id from public.event_days where tournament_id = pg_temp.id(event);
  insert into public.division_courts (tournament_id, division_id, court_id, court_no)
  select tournament_id, pg_temp.id(d), id, court_no from public.courts where tournament_id = pg_temp.id(event);
end;
$$;

create function pg_temp.fixture(event integer, d integer, s integer)
returns void language plpgsql as $$
begin
  perform pg_temp.event(event, false);
  insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute)
  values (pg_temp.id(event * 100 + 1), pg_temp.id(event), '2026-12-12', 1, 480, 1080),
    (pg_temp.id(event * 100 + 2), pg_temp.id(event), '2026-12-13', 2, 480, 1080);
  insert into public.courts (id, tournament_id, court_no)
  values (pg_temp.id(event * 100 + 3), pg_temp.id(event), 1),
    (pg_temp.id(event * 100 + 4), pg_temp.id(event), 2);
  perform pg_temp.details(event, d, s);
end;
$$;

create function pg_temp.add_match(
  n integer, s integer, number integer, start_at timestamptz,
  court integer default 1, locked boolean default false
) returns void language sql as $$
  insert into public.matches (
    id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
    match_no, court_no, scheduled_at, schedule_locked, exact_time
  )
  select pg_temp.id(n), tournament_id, division_id, id, 'rr:g1:r1:m' || n, 1, 1,
    number, court, start_at, locked, true
  from public.stages where id = pg_temp.id(s);
$$;

create function pg_temp.publish(event integer) returns void language sql as $$
  update public.tournaments set published_at = '2026-12-11T00:00:00Z' where id = pg_temp.id(event);
$$;

create function pg_temp.call(n integer) returns void language sql as $$
  insert into public.match_calls (match_id, tournament_id, division_id, court_no, batch_id, called_by)
  select id, tournament_id, division_id, court_no, pg_temp.id(n), pg_temp.id(1)
  from public.matches where id = pg_temp.id(n);
$$;

create function pg_temp.revision(event integer) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(event);
$$;

create function pg_temp.version(event integer) returns bigint language sql stable as $$
  select coalesce((select version from public.schedule_drafts where tournament_id = pg_temp.id(event)), 0);
$$;

create function pg_temp.renumber(event integer, version bigint default null) returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.renumber_schedule_draft_v1(%L,%s)', pg_temp.id(event),
    coalesce(version, pg_temp.version(event))));
$$;

create function pg_temp.apply(event integer, revision bigint default null, version bigint default null)
returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.apply_schedule_draft_v1(%L,%s,%s)', pg_temp.id(event),
    coalesce(revision, pg_temp.revision(event)), coalesce(version, pg_temp.version(event))));
$$;

create function pg_temp.save(n integer, court integer, start_at timestamptz, locked boolean default false)
returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.save_schedule_draft_v1(%L,%s,%L)', m.tournament_id,
    coalesce(h.version, 0), jsonb_build_array(jsonb_build_object(
      'match_id', m.id, 'court_no', court, 'scheduled_at', start_at, 'schedule_locked', locked,
      'expected_court_no', coalesce(d.court_no, m.court_no),
      'expected_scheduled_at', coalesce(d.scheduled_at, m.scheduled_at),
      'expected_schedule_locked', coalesce(d.schedule_locked, m.schedule_locked)))))
  from public.matches m
  left join public.schedule_drafts h on h.tournament_id = m.tournament_id
  left join public.schedule_draft_matches d on d.match_id = m.id and d.tournament_id = m.tournament_id
  where m.id = pg_temp.id(n);
$$;

create function pg_temp.match_state(event integer) returns jsonb language sql stable as $$
  select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id = pg_temp.id(event);
$$;

create function pg_temp.draft_rows(event integer) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(d) order by match_id), '[]')
  from public.schedule_draft_matches d where tournament_id = pg_temp.id(event);
$$;

create function pg_temp.state(event integer) returns jsonb language sql stable as $$
  select jsonb_build_object('matches', pg_temp.match_state(event), 'rows', pg_temp.draft_rows(event),
    'version', pg_temp.version(event), 'revision', pg_temp.revision(event));
$$;

create function pg_temp.outbox() returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(o) order by id), '[]') from public.push_outbox o;
$$;

create function pg_temp.conflict(n integer, reason text) returns jsonb language sql immutable as $$
  select jsonb_build_object('match_id', pg_temp.id(n), 'reason', reason);
$$;

create function pg_temp.conflicts(variadic entries jsonb[]) returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', 'draft_conflicts', 'conflicts', entries);
$$;

create function pg_temp.pair(event integer, first_id integer, second_id integer, first_no integer, second_no integer)
returns void language plpgsql as $$
begin
  perform pg_temp.fixture(event, event + 400, event + 500);
  perform pg_temp.add_match(first_id, event + 500, first_no, '2026-12-12T01:00:00Z');
  perform pg_temp.add_match(second_id, event + 500, second_no, '2026-12-12T02:00:00Z');
  perform pg_temp.publish(event);
end;
$$;

-- Match writes that simulate another request must advance their own revision.
create function pg_temp.postgres_request() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('private.schedule_revision_markers', '', true);
end;
$$;

create temporary table snapshots (label text primary key, state jsonb not null);

insert into auth.users (id, email) values
  (pg_temp.id(1), '185-s2-owner@example.test'),
  (pg_temp.id(2), '185-s2-outsider@example.test');

-- C-13: A successful zero-candidate request still advances the draft version.
select pg_temp.event(10);
select is(pg_temp.renumber(10), '{"ok":true,"version":1,"count":0,"changed":0}'::jsonb,
  'C-13 the owner renumbers an empty published schedule without creating rows');

-- Fixture F: two divisions with the same stage order and 14 placed matches.
select pg_temp.fixture(11, 201, 301);
select pg_temp.details(11, 202, 302);
insert into public.matches (
  id, tournament_id, division_id, stage_id, match_key, court_no, scheduled_at, status,
  schedule_locked, match_no, round_no, group_no, score_a, score_b, exact_time
)
select pg_temp.id(f.n), pg_temp.id(11), stage.division_id, stage.id, f.key, f.court, f.starts::timestamptz,
  f.status::public.match_status, f.locked, f.old_no, 1, 1, f.score_a, f.score_b, true
from (values
  (101, 301, 'first',     1, '2026-12-12T01:00:00Z',        'pending', false, 20,   null, null),
  (102, 301, 'micro-a',   2, '2026-12-12T02:00:00.000001Z', 'pending', false, 21,   null, null),
  (103, 302, 'micro-b',   1, '2026-12-12T02:00:00.000002Z', 'pending', false, 22,   null, null),
  (104, 301, '𝐀',        1, '2026-12-12T03:00:00Z',        'pending', false, 23,   null, null),
  (105, 302, 'ｚ',       1, '2026-12-12T03:00:00Z',        'pending', false, 24,   null, null),
  (106, 301, 'unlocked',  2, '2026-12-12T04:00:00Z',        'pending', true,  25,   null, null),
  (107, 302, 'no-number', 1, '2026-12-12T05:00:00Z',        'pending', false, null, null, null),
  (108, 301, 'cross-day', 2, '2026-12-12T00:30:00Z',        'pending', false, 26,   null, null),
  (109, 301, 'called',    1, '2026-12-12T06:00:00Z',        'pending', false, 2,    null, null),
  (110, 302, 'playing',   1, '2026-12-12T07:00:00Z',        'playing', false, 4,    null, null),
  (111, 301, 'done',      1, '2026-12-12T08:00:00Z',        'done',    false, 6,    13,   2),
  (112, 302, 'scored',    1, '2026-12-12T09:00:00Z',        'pending', false, 8,    1,    null),
  (113, 301, 'fixed',     2, '2026-12-12T09:30:00Z',        'pending', true,  10,   null, null),
  (114, 302, 'new-fixed', 2, '2026-12-12T08:30:00Z',        'pending', false, 12,   null, null)
) f(n, s, key, court, starts, status, locked, old_no, score_a, score_b)
join public.stages stage on stage.id = pg_temp.id(f.s);

create temporary table f_expected (match_id uuid primary key, new_no integer, candidate boolean);
insert into f_expected
select pg_temp.id(n), new_no, n <= 108
from (values (101,1), (102,3), (103,5), (104,9), (105,7), (106,11), (107,13),
             (108,14), (109,2), (110,4), (111,6), (112,8), (113,10), (114,12)) fixture(n, new_no);
select pg_temp.publish(11);
select pg_temp.call(109);
select is(pg_temp.save(106, 2, '2026-12-12T04:00:00Z')->>'ok', 'true', 'F saves an unlock');
select is(pg_temp.save(108, 1, '2026-12-13T01:00:00Z')->>'ok', 'true', 'F saves a cross-day court move');
select is(pg_temp.save(114, 2, '2026-12-12T08:30:00Z', true)->>'ok', 'true', 'F saves a new lock');
insert into public.push_outbox (kind, tournament_id, match_id, not_before, prev_court_no, prev_scheduled_at)
values ('match_changed', pg_temp.id(11), pg_temp.id(108), now() + interval '1 hour', 2, '2026-12-12T00:30:00Z');

-- C-1 / C-2: Draft-only renumbering, followed by a complete live-number check.
insert into snapshots values ('F before', pg_temp.state(11) || jsonb_build_object('outbox', pg_temp.outbox()));
select is(pg_temp.renumber(11), '{"ok":true,"version":4,"count":9,"changed":8}'::jsonb,
  'C-1 and C-4 renumber returns the exact new draft version, row count and number of changed candidates');
select is(pg_temp.state(11) - 'rows' - 'version' || jsonb_build_object('outbox', pg_temp.outbox()),
  state - 'rows' - 'version', 'C-1 renumber keeps matches, revision and outbox unchanged')
from snapshots where label = 'F before';
select results_eq(
  $$select match_id, match_no from public.schedule_draft_matches where tournament_id = pg_temp.id(11)
    and match_id in (select match_id from f_expected where candidate) order by match_id$$,
  $$select match_id, new_no from f_expected where candidate order by match_id$$,
  'C-1 and C-4 numbered draft matches follow F, including time and Unicode sorting');
select is((select d.match_no from public.schedule_draft_matches d where d.match_id = pg_temp.id(114)),
  12, 'C-2 an effectively fixed draft row keeps its live number');
select is((select count(*) from public.schedule_draft_matches
  where tournament_id = pg_temp.id(11) and match_id in
    (select match_id from f_expected where not candidate and match_id <> pg_temp.id(114))),
  0::bigint, 'C-2 called, playing, done, scored and live-fixed matches gain no draft rows');

-- C-4: Renumbering the same effective schedule again changes only the version.
insert into snapshots values ('F first renumber', pg_temp.draft_rows(11));
select is(pg_temp.renumber(11), '{"ok":true,"version":5,"count":9,"changed":0}'::jsonb,
  'C-4 a second renumber changes zero numbers');
select is(pg_temp.draft_rows(11), state, 'C-4 the second renumber preserves the draft rows')
from snapshots where label = 'F first renumber';
select is((select count(*) from public.schedule_draft_matches
  where tournament_id = pg_temp.id(11) and match_no is distinct from source_match_no),
  8::bigint, 'C-4 the second renumber preserves all eight pending number changes');

-- C-6: F has both number and placement changes and an unsent outbox row.
select is(pg_temp.apply(11),
  jsonb_build_object('ok', true, 'revision', pg_temp.revision(11) + 1, 'version', 6, 'applied', 9),
  'C-6 F applies both kinds of changes with exactly one revision bump');
select is(pg_temp.revision(11), (state->>'revision')::bigint + 1, 'C-6 the live revision advances only once')
from snapshots where label = 'F before';
select is(pg_temp.outbox(), state->'outbox', 'C-6 applying F preserves the entire outbox')
from snapshots where label = 'F before';
select results_eq(
  $$select id, match_no from public.matches where tournament_id = pg_temp.id(11) order by id$$,
  $$select match_id, new_no from f_expected order by match_id$$,
  'C-1 and C-2 successfully apply the complete number map including protected matches');
select ok(court_no = 1 and scheduled_at = '2026-12-13T01:00:00Z',
  'C-6 apply writes both the court and cross-day time for F') from public.matches where id = pg_temp.id(108);
select results_eq(
  $$select action, match_no, court_no from public.operation_log
    where tournament_id = pg_temp.id(11) and action = 'move_court' order by id$$,
  $$values ('move_court'::text, 14, 1)$$,
  'C-6 the existing move record captures the new number exactly once');

-- C-3 / C-6: A number-only swap uses both CAS values and leaves the outbox intact.
select pg_temp.pair(12, 121, 122, 2, 1);
insert into public.push_outbox (kind, tournament_id, match_id, not_before, prev_court_no, prev_scheduled_at)
values ('match_changed', pg_temp.id(12), pg_temp.id(121), now() + interval '1 hour', 2, '2026-12-12T01:00:00Z');
insert into snapshots values ('swap before', pg_temp.state(12) || jsonb_build_object('outbox', pg_temp.outbox()));
select is(pg_temp.renumber(12), '{"ok":true,"version":1,"count":2,"changed":2}'::jsonb,
  'C-3 renumber stages a number swap');
select is(pg_temp.renumber(12, 0), '{"ok":false,"code":"stale_draft"}'::jsonb,
  'C-3 renumber rejects stale draft versions');
select is(pg_temp.apply(12, pg_temp.revision(12) - 1, 0), '{"ok":false,"code":"stale_revision"}'::jsonb,
  'C-3 apply checks stale revision before stale draft version');
select is(pg_temp.apply(12, null, 0), '{"ok":false,"code":"stale_draft"}'::jsonb,
  'C-3 apply checks version when revision is current');
select is(pg_temp.apply(12),
  jsonb_build_object('ok', true, 'revision', (state->>'revision')::bigint + 1, 'version', 2, 'applied', 2),
  'C-3 and C-6 apply swaps occupied numbers and reports R+1')
from snapshots where label = 'swap before';
select results_eq(
  $$select match_no from public.matches where tournament_id = pg_temp.id(12) order by id$$,
  $$values (1), (2)$$, 'C-3 official numbers swap without a uniqueness error');
select is(pg_temp.revision(12), (state->>'revision')::bigint + 1, 'C-6 number-only apply advances revision once')
from snapshots where label = 'swap before';
select is(pg_temp.outbox(), state->'outbox', 'C-6 number-only apply preserves the entire outbox')
from snapshots where label = 'swap before';
select is(pg_temp.draft_rows(12), '[]'::jsonb, 'C-3 apply removes the completed draft');

-- C-3b: The three distinct apply paths for an initially unnumbered match.
select pg_temp.fixture(13, 413, 513);
select pg_temp.fixture(14, 414, 514);
select pg_temp.fixture(15, 415, 515);
select pg_temp.add_match(131, 513, null, '2026-12-12T01:00:00Z');
select pg_temp.add_match(141, 514, null, '2026-12-12T01:00:00Z');
select pg_temp.add_match(151, 515, null, '2026-12-12T01:00:00Z');
select pg_temp.publish(13);
select pg_temp.publish(14);
select pg_temp.publish(15);
select is(pg_temp.renumber(13), '{"ok":true,"version":1,"count":1,"changed":1}'::jsonb,
  'C-3b draft assigns a number to the unnumbered candidate');
select is(pg_temp.save(141, 2, '2026-12-12T01:30:00Z')->>'ok', 'true', 'C-3b saves a move with a null number');
select is(pg_temp.save(151, 1, '2026-12-12T01:00:00Z', true)->>'ok', 'true', 'C-3b saves a lock with a null number');
insert into snapshots
select 'null ' || event, pg_temp.state(event) from (values (13), (14), (15)) fixture(event);
select is(pg_temp.apply(event),
  jsonb_build_object('ok', true, 'revision', (s.state->>'revision')::bigint + 1, 'version', 2, 'applied', 1),
  'C-3b apply reports R+1 for ' || scenario)
from (values (13,'number change'), (14,'position-only change'), (15,'lock-only change')) fixture(event, scenario)
join snapshots s on s.label = 'null ' || event order by event;
select is(pg_temp.revision(event), (s.state->>'revision')::bigint + 1, 'C-3b persisted revision R+1 for event ' || event)
from (values (13), (14), (15)) fixture(event) join snapshots s on s.label = 'null ' || event order by event;
select results_eq(
  $$select match_no, court_no, scheduled_at, schedule_locked from public.matches
    where id in (pg_temp.id(131), pg_temp.id(141), pg_temp.id(151)) order by id$$,
  $$values (1, 1, '2026-12-12T01:00:00Z'::timestamptz, false),
    (null::integer, 2, '2026-12-12T01:30:00Z'::timestamptz, false),
    (null::integer, 1, '2026-12-12T01:00:00Z'::timestamptz, true)$$,
  'C-3b official numbers, placement and lock match the three drafts');

-- C-7: A call after renumber prevents applying the stale number for that match.
select pg_temp.pair(16, 161, 162, 9, 8);
select is(pg_temp.renumber(16), '{"ok":true,"version":1,"count":2,"changed":2}'::jsonb,
  'C-7 stage two number changes before the call');
select pg_temp.call(161);
insert into snapshots values ('after call 16', pg_temp.match_state(16));
select is(pg_temp.apply(16), pg_temp.conflicts(pg_temp.conflict(161, 'not_movable')),
  'C-7 apply rejects the called match');
select is(pg_temp.match_state(16), state, 'C-7 rejected apply leaves all matches unchanged')
from snapshots where label = 'after call 16';
select is(pg_temp.renumber(16)->>'count', '1', 'C-7 recalculation removes the called number-only draft');
select is(pg_temp.apply(16)->>'ok', 'true', 'C-7 apply succeeds with the remaining match');
select results_eq(
  $$select match_no from public.matches where tournament_id = pg_temp.id(16) order by id$$,
  $$values (9), (1)$$, 'C-7 the called match keeps its original number');
select pg_temp.pair(17, 171, 172, 2, 1);
select is(pg_temp.renumber(17)->>'count', '2', 'C-7 stage the two-way swap');
select pg_temp.call(171);
select is(pg_temp.apply(17), pg_temp.conflicts(pg_temp.conflict(171, 'not_movable')),
  'C-7 rejects the called half of the swap');
select is(pg_temp.renumber(17)->>'count', '0', 'C-7 recalculating the swap removes both draft rows');
select is(pg_temp.apply(17), '{"ok":false,"code":"empty_draft"}'::jsonb, 'C-7 apply now sees an empty draft');
select results_eq(
  $$select match_no from public.matches where tournament_id = pg_temp.id(17) order by id$$,
  $$values (2), (1)$$, 'C-7 both matches keep their original numbers after recovery');

-- C-8(1): Removing one swap row makes the other row's number unavailable.
select pg_temp.pair(18, 181, 182, 2, 1);
select is(pg_temp.renumber(18)->>'count', '2', 'C-8 stage a swap');
select is(pg_temp.rpc(format('select public.remove_schedule_draft_matches_v1(%L,1,array[%L::uuid])',
  pg_temp.id(18), pg_temp.id(181))), '{"ok":true,"version":2,"count":1}'::jsonb,
  'C-8 remove the draft that would free the other target number');
insert into snapshots values ('number taken 18', pg_temp.match_state(18));
select is(pg_temp.apply(18), pg_temp.conflicts(pg_temp.conflict(182, 'number_taken')),
  'C-8 apply identifies only the draft row with the duplicate target');
select is(pg_temp.match_state(18), state, 'C-8 the rejected swap leaves all live matches unchanged')
from snapshots where label = 'number taken 18';
select is(pg_temp.renumber(18)->>'count', '2', 'C-8 recalculation restores the removed swap row');
select is(pg_temp.apply(18)->>'ok', 'true', 'C-8 apply succeeds after redoing the swap');
select results_eq(
  $$select match_no from public.matches where tournament_id = pg_temp.id(18) order by id$$,
  $$values (1), (2)$$, 'C-8 the recovered swap has distinct numbers');

-- C-8(2): A match added by postgres claims an unused number targeted by the draft.
select pg_temp.fixture(19, 419, 519);
select pg_temp.add_match(191, 519, 9, '2026-12-12T01:00:00Z');
select pg_temp.publish(19);
select is(pg_temp.renumber(19)->>'count', '1', 'C-8 stage the unused number 1');
insert into snapshots values ('before insert 19', pg_temp.state(19));
select pg_temp.postgres_request();
select pg_temp.add_match(192, 519, 1, '2026-12-12T02:00:00Z');
select is(pg_temp.revision(19), (state->>'revision')::bigint + 1, 'C-8 postgres insertion advances revision')
from snapshots where label = 'before insert 19';
insert into snapshots values ('number taken 19', pg_temp.match_state(19));
select is(pg_temp.apply(19), pg_temp.conflicts(pg_temp.conflict(191, 'number_taken')),
  'C-8 apply at the latest revision reports the inserted match took the number');
select is(pg_temp.match_state(19), state, 'C-8 the rejected apply leaves both matches unchanged')
from snapshots where label = 'number taken 19';
select is(pg_temp.renumber(19)->>'count', '2', 'C-8 recalculation includes the new match');
select is(pg_temp.apply(19)->>'ok', 'true', 'C-8 apply succeeds after accounting for the new match');
select results_eq(
  $$select match_no from public.matches where tournament_id = pg_temp.id(19) order by id$$,
  $$values (1), (2)$$, 'C-8 the final numbers account for the newly added match');

-- C-9: A postgres write changes the original number and advances the official revision.
select pg_temp.pair(20, 211, 212, 9, 8);
select is(pg_temp.renumber(20)->>'count', '2', 'C-9 stage changes to both numbers');
insert into snapshots values ('before postgres edit 20', pg_temp.state(20));
select pg_temp.postgres_request();
update public.matches set match_no = 7 where id = pg_temp.id(211);
select is(pg_temp.revision(20), (state->>'revision')::bigint + 1, 'C-9 direct number edit advances revision')
from snapshots where label = 'before postgres edit 20';
insert into snapshots values ('after postgres edit 20', pg_temp.state(20));
select is(pg_temp.apply(20), pg_temp.conflicts(pg_temp.conflict(211, 'source_changed')),
  'C-9 apply at the latest revision detects the changed original number');
select is(pg_temp.state(20), state, 'C-9 conflict preserves the new number, revision and draft')
from snapshots where label = 'after postgres edit 20';

-- C-10: Move Y before X, then move X away and back while retaining the number draft.
select pg_temp.pair(21, 221, 222, 1, 2);
select is(pg_temp.save(222, 1, '2026-12-12T00:30:00Z')->>'ok', 'true', 'C-10 move Y before X');
select is(pg_temp.renumber(21)->>'changed', '2', 'C-10 moving Y renumbers both matches');
select is(pg_temp.save(221, 2, '2026-12-12T03:00:00Z')->>'ok', 'true', 'C-10 move X');
select is((select match_no from public.schedule_draft_matches where match_id = pg_temp.id(221)),
  2, 'C-10 moving X preserves the draft number');
select is(pg_temp.save(221, 1, '2026-12-12T01:00:00Z')->>'count', '2', 'C-10 returning X leaves its row in the draft');
select ok(d.match_no is not distinct from 2 and (d.court_no, d.scheduled_at) is not distinct from (m.court_no, m.scheduled_at),
  'C-10 X has its original position and its changed number')
from public.schedule_draft_matches d join public.matches m on m.id = d.match_id where d.match_id = pg_temp.id(221);
select is(pg_temp.save(222, 1, '2026-12-12T02:00:00Z')->>'ok', 'true', 'C-10 move Y back');
select is(pg_temp.renumber(21)->>'count', '0', 'C-10 original order restores both numbers and removes both rows');

-- C-10b: Locking a draft restores its original number and prevents further renumbering.
select pg_temp.pair(22, 231, 232, 2, 1);
select is(pg_temp.renumber(22)->>'count', '2', 'C-10b stage two changed numbers');
select is(pg_temp.save(231, 1, '2026-12-12T01:00:00Z', true)->>'ok', 'true', 'C-10b save a lock after renumbering');
select ok(schedule_locked and match_no is not distinct from source_match_no,
  'C-10b locking X restores its original target number')
from public.schedule_draft_matches where match_id = pg_temp.id(231);
select throws_ok($$update public.schedule_draft_matches set match_no = 3 where match_id = pg_temp.id(231)$$,
  '23514', null, 'C-10b the fixed-number check rejects direct writes');
select is(pg_temp.renumber(22)->>'count', '1', 'C-10b renumber retains only the lock draft');
select is((select match_no from public.schedule_draft_matches where match_id = pg_temp.id(231)),
  2, 'C-10b recalculation leaves the fixed number unchanged');
select is(pg_temp.apply(22)->>'ok', 'true', 'C-10b apply the remaining lock');
select ok(schedule_locked and match_no is not distinct from 2, 'C-10b official lock is set and number stays unchanged')
from public.matches where id = pg_temp.id(231);

-- C-10c: Even tournaments with the same owner have separate drafts and numbers.
select pg_temp.pair(23, 241, 242, 2, 1);
select pg_temp.pair(24, 251, 252, 8, 9);
select is(pg_temp.save(251, 2, '2026-12-12T01:00:00Z')->>'ok', 'true', 'C-10c create a draft in T2');
insert into snapshots values ('T2 before T1', pg_temp.state(24));
select is(pg_temp.renumber(23)->>'count', '2', 'C-10c renumber T1');
select is(pg_temp.apply(23)->>'ok', 'true', 'C-10c apply T1');
select is(pg_temp.state(24), state, 'C-10c T2 matches, draft, revision and version stay unchanged')
from snapshots where label = 'T2 before T1';
select pg_temp.postgres_request();
insert into public.schedule_draft_matches (
  tournament_id, match_id, court_no, scheduled_at, schedule_locked,
  source_court_no, source_scheduled_at, source_schedule_locked, match_no, source_match_no
)
select pg_temp.id(23), id, court_no, scheduled_at, schedule_locked,
  court_no, scheduled_at, schedule_locked, match_no, match_no
from public.matches where id = pg_temp.id(252);
insert into snapshots values ('crossed T1', pg_temp.state(23)), ('crossed T2', pg_temp.state(24));
select throws_ok($$select pg_temp.renumber(23)$$, '40001', null, 'C-10c reject the mismatched draft row');
select is(pg_temp.state(23), state, 'C-10c T1 stays unchanged after wrong-scope rejection')
from snapshots where label = 'crossed T1';
select is(pg_temp.state(24), state, 'C-10c T2 stays unchanged after wrong-scope rejection')
from snapshots where label = 'crossed T2';

-- C-11: A lock-only change is still valid on a called match.
select pg_temp.pair(25, 261, 262, 1, 2);
select is(pg_temp.save(261, 1, '2026-12-12T01:00:00Z', true)->>'ok', 'true', 'C-11 save a lock-only draft');
select pg_temp.call(261);
select is(pg_temp.apply(25)->>'ok', 'true', 'C-11 apply a lock after the match was called');
select ok(m.schedule_locked and m.match_no is not distinct from 1 and c.court_no = 1,
  'C-11 apply keeps the live number and the call')
from public.matches m join public.match_calls c on c.match_id = m.id where m.id = pg_temp.id(261);

-- C-12: Ownership does not leak existence, and only authenticated has EXECUTE besides postgres.
select is(pg_temp.rpc(format('select public.renumber_schedule_draft_v1(%L,0)', pg_temp.id(25)), 2),
  '{"ok":false,"code":"not_found"}'::jsonb, 'C-12 reject a non-owner');
select is(pg_temp.rpc(format('select public.renumber_schedule_draft_v1(%L,0)', pg_temp.id(99)), 2),
  '{"ok":false,"code":"not_found"}'::jsonb, 'C-12 an unknown tournament has the same response');
select ok(p.prosecdef and p.provolatile = 'v' and p.proconfig = array['search_path=""']
    and p.proowner = 'postgres'::regrole,
  'C-12 the new RPC is volatile, postgres-owned and security-definer with an empty search path')
from pg_proc p where p.oid = 'public.renumber_schedule_draft_v1(uuid,bigint)'::regprocedure;
select ok(has_function_privilege('authenticated', p.oid, 'EXECUTE')
    and not has_function_privilege('anon', p.oid, 'EXECUTE')
    and not has_function_privilege('service_role', p.oid, 'EXECUTE')
    and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
      where a.grantee = 0 and a.privilege_type = 'EXECUTE'),
  'C-12 PUBLIC, anon and service_role cannot execute the new RPC')
from pg_proc p where p.oid = 'public.renumber_schedule_draft_v1(uuid,bigint)'::regprocedure;

-- C-13: Validate input, authorization, transaction state, publication and version in order.
select pg_temp.event(26, false);
select is(pg_temp.rpc(format('select public.renumber_schedule_draft_v1(%L,null)', pg_temp.id(99)), 2),
  '{"ok":false,"code":"invalid_payload"}'::jsonb, 'C-13 a missing version takes precedence over not_found');
select is(pg_temp.rpc(format('select public.renumber_schedule_draft_v1(%L,9223372036854775807)', pg_temp.id(26)), 1, 26),
  '{"ok":false,"code":"invalid_payload"}'::jsonb, 'C-13 maximal version takes precedence over transaction state');
select is(pg_temp.rpc(format('select public.renumber_schedule_draft_v1(%L,2)', pg_temp.id(26)), 2, 26),
  '{"ok":false,"code":"not_found"}'::jsonb, 'C-13 not_found takes precedence over transaction state');
select is(pg_temp.rpc(format('select public.renumber_schedule_draft_v1(%L,2)', pg_temp.id(26)), 1, 26),
  '{"ok":false,"code":"invalid_transaction_state"}'::jsonb, 'C-13 reject an existing revision marker first');
select is(pg_temp.renumber(26, 2), '{"ok":false,"code":"tournament_not_published"}'::jsonb,
  'C-13 publication takes precedence over a stale draft version');
select is(pg_temp.renumber(25), '{"ok":true,"version":3,"count":0,"changed":0}'::jsonb,
  'C-13 a numbered schedule in order creates no draft rows');
select pg_temp.pair(27, 271, 272, 2, 1);
select is(pg_temp.renumber(27)->>'count', '2', 'C-13 create rows for the null-target constraint check');
select throws_ok($$update public.schedule_draft_matches set match_no = null where match_id = pg_temp.id(271)$$,
  '23514', null, 'C-13 a draft cannot erase a populated original number');

select * from finish();
rollback;
