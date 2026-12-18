-- #185 S1a integration coverage on the migrated disposable database.
begin;
select plan(199);

-- Exercise the status and actual-start predicates independently. Like the
-- tiebreak editability tests, this transaction rolls the fixture constraints back.
alter table public.matches drop constraint matches_done_has_scores,
  drop constraint matches_actual_started_requires_start;

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('18500000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.revision() returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(10);
$$;

create function pg_temp.draft_version() returns bigint language sql stable as $$
  select coalesce((select version from public.schedule_drafts where tournament_id = pg_temp.id(10)), 0);
$$;

create function pg_temp.outbox() returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(o) order by id), '[]') from public.push_outbox o;
$$;

create function pg_temp.state() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'revision', pg_temp.revision(),
    'matches', (select jsonb_agg(to_jsonb(m) order by id) from public.matches m where tournament_id = pg_temp.id(10)),
    'header', (select to_jsonb(d) from public.schedule_drafts d where tournament_id = pg_temp.id(10)),
    'draft', (select jsonb_agg(to_jsonb(d) order by match_id) from public.schedule_draft_matches d
      where tournament_id = pg_temp.id(10)),
    'outbox', pg_temp.outbox()
  );
$$;

-- Each call models a separate request within the outer rollback transaction.
create function pg_temp.rpc(statement text, actor integer default 1, marked boolean default false)
returns jsonb language plpgsql as $$
declare reply jsonb;
begin
  perform set_config('request.jwt.claim.sub', coalesce(pg_temp.id(actor)::text, ''), true);
  perform set_config('request.jwt.claims',
    case when actor is null then '{}' else jsonb_build_object('sub', pg_temp.id(actor), 'role', 'authenticated')::text end, true);
  perform set_config('private.schedule_revision_markers',
    case when marked then pg_temp.id(10)::text else '' end, true);
  set local role authenticated;
  execute statement into reply;
  reset role;
  return reply;
end;
$$;

create function pg_temp.change(
  match_number integer, court integer, start_at text, locked boolean default false,
  expected_court integer default 1, expected_at text default '2026-12-12T09:00:00+08:00',
  expected_locked boolean default false
)
returns jsonb language sql immutable as $$
  select jsonb_build_object('match_id', pg_temp.id(match_number), 'court_no', court,
    'scheduled_at', start_at, 'schedule_locked', locked,
    'expected_court_no', expected_court, 'expected_scheduled_at', expected_at,
    'expected_schedule_locked', expected_locked);
$$;

create function pg_temp.save_changes(changes jsonb, version bigint default null) returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.save_schedule_draft_v1(%L,%s,%L)',
    pg_temp.id(10), coalesce(version, pg_temp.draft_version()), changes));
$$;

create function pg_temp.apply_draft(revision bigint default null, version bigint default null)
returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.apply_schedule_draft_v1(%L,%s,%s)',
    pg_temp.id(10), coalesce(revision, pg_temp.revision()), coalesce(version, pg_temp.draft_version())));
$$;

create function pg_temp.discard_draft(version bigint default null) returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.discard_schedule_draft_v1(%L,%s)',
    pg_temp.id(10), coalesce(version, pg_temp.draft_version())));
$$;

create function pg_temp.adjust_first(court integer) returns jsonb language sql as $$
  select pg_temp.rpc(format('select public.adjust_match_v1(%L,%L,%L,%s,%s,%L,true)',
    pg_temp.id(10), pg_temp.id(20), pg_temp.id(101), pg_temp.revision(), court, '2026-12-12T09:00:00+08:00'));
$$;

create function pg_temp.mark_called(match_number integer) returns void language sql as $$
  insert into public.match_calls (match_id, tournament_id, division_id, court_no, batch_id, called_by)
  select id, tournament_id, division_id, court_no, pg_temp.id(71), pg_temp.id(1)
  from public.matches where id = pg_temp.id(match_number);
$$;

insert into auth.users (id, email) values
  (pg_temp.id(1), 'draft185-owner@example.test'), (pg_temp.id(2), 'draft185-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  (pg_temp.id(10), pg_temp.id(1), 'Draft fixture', 'tap-185-drafts'),
  (pg_temp.id(11), pg_temp.id(2), 'Other fixture', 'tap-185-other');
insert into public.divisions (id, tournament_id, name, division_order) values
  (pg_temp.id(20), pg_temp.id(10), 'Open', 1), (pg_temp.id(21), pg_temp.id(11), 'Open', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.id(s), pg_temp.id(t), pg_temp.id(d), 1, 'Round robin', 'round_robin',
  '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
from (values (30,10,20), (31,11,21)) fixture(s,t,d);
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.id(59 + n), pg_temp.id(10), pg_temp.id(20), 'Team ' || n, n from generate_series(1,4) n;
insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute) values
  (pg_temp.id(40), pg_temp.id(10), '2026-12-12', 1, 480, 1080),
  (pg_temp.id(41), pg_temp.id(10), '2026-12-13', 2, 480, 1080);
insert into public.division_days (tournament_id, division_id, event_day_id, end_minute)
values (pg_temp.id(10), pg_temp.id(20), pg_temp.id(40), 720),
  (pg_temp.id(10), pg_temp.id(20), pg_temp.id(41), null);
insert into public.courts (id, tournament_id, court_no) values
  (pg_temp.id(51), pg_temp.id(10), 1), (pg_temp.id(52), pg_temp.id(10), 2),
  (pg_temp.id(53), pg_temp.id(10), 3), (pg_temp.id(54), pg_temp.id(11), 1);
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  (pg_temp.id(10), pg_temp.id(20), pg_temp.id(51), 1),
  (pg_temp.id(10), pg_temp.id(20), pg_temp.id(52), 2);
insert into public.matches (id, tournament_id, division_id, stage_id, match_key, round_no,
  group_no, team_a_id, team_b_id, court_no, scheduled_at, exact_time, match_no) values
  (pg_temp.id(101), pg_temp.id(10), pg_temp.id(20), pg_temp.id(30), 'rr:g1:r1:m1', 1, 1,
    pg_temp.id(60), pg_temp.id(61), 1, '2026-12-12T09:00:00+08:00', true, 9),
  (pg_temp.id(102), pg_temp.id(10), pg_temp.id(20), pg_temp.id(30), 'rr:g1:r1:m2', 1, 1,
    pg_temp.id(62), pg_temp.id(63), 2, '2026-12-12T10:00:00+08:00', true, 2),
  (pg_temp.id(103), pg_temp.id(11), pg_temp.id(21), pg_temp.id(31), 'rr:g1:r1:m1', 1, 1,
    null, null, 1, '2026-12-12T09:00:00+08:00', true, 1);
select is(pg_temp.rpc(format('select public.publish_tournament(%L,%s)', pg_temp.id(10), pg_temp.revision()))->>'ok',
  'true', 'publish the fixture through the lifecycle RPC');

create temporary table saved_state (label text primary key, value jsonb not null);

-- A-1: Save changes only the draft tables and copies the live source tuple.
insert into saved_state values ('before first save', pg_temp.state());
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:15:00+08:00')),0),
  '{"ok":true,"version":1,"count":1}'::jsonb, 'A-1 first save advances the version to 1');
select is(pg_temp.state() - 'header' - 'draft', value - 'header' - 'draft',
  'A-1 matches, revision and entire push outbox are unchanged') from saved_state where label = 'before first save';
select ok((d.source_court_no,d.source_scheduled_at,d.source_schedule_locked)
    is not distinct from (m.court_no,m.scheduled_at,m.schedule_locked)
    and d.court_no = 2 and d.scheduled_at = '2026-12-12T09:15:00+08:00',
  'A-1 the draft keeps the original position and fixed state')
from public.schedule_draft_matches d join public.matches m on m.id = d.match_id where d.match_id = pg_temp.id(101);
select ok(updated_by = pg_temp.id(1) and updated_at is not null,
  'A-1 the header records the owner and update time') from public.schedule_drafts where tournament_id = pg_temp.id(10);

-- A-2: Read expected fields from the draft on subsequent saves.
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:30:00+08:00',
    false,2,'2026-12-12T09:15:00+08:00')),1),
  '{"ok":true,"version":2,"count":1}'::jsonb, 'A-2 update an existing draft row');
select ok((source_court_no,source_scheduled_at,source_schedule_locked)
    = (1,'2026-12-12T09:00:00+08:00'::timestamptz,false)
    and (court_no,scheduled_at) = (1,'2026-12-12T09:30:00+08:00'::timestamptz),
  'A-2 original tuple remains unchanged') from public.schedule_draft_matches where match_id = pg_temp.id(101);
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:00:00+08:00',
    false,1,'2026-12-12T09:30:00+08:00')),2),
  '{"ok":true,"version":3,"count":0}'::jsonb, 'A-2 returning to the live tuple removes the row');

-- A-3: A real board adjustment invalidates the old effective state for move,
-- swap and lock-only requests. The fresh request captures the adjusted source.
select is(pg_temp.adjust_first(2)->>'ok', 'true', 'A-3 board moves the first match to court 2');
insert into saved_state values ('before stale saves', pg_temp.state());
select is(pg_temp.save_changes(changes),
  jsonb_build_object('ok',false,'code','stale_match','match_ids',jsonb_build_array(pg_temp.id(101))),
  'A-3 stale ' || kind)
from (values
  ('move', jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:15:00+08:00'))),
  ('swap', jsonb_build_array(pg_temp.change(101,2,'2026-12-12T10:00:00+08:00'),
    pg_temp.change(102,1,'2026-12-12T09:00:00+08:00',false,2,'2026-12-12T10:00:00+08:00'))),
  ('lock', jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:00:00+08:00',true)))
) stale(kind, changes);
select is(pg_temp.state(), value, 'A-3 stale saves create no draft changes')
from saved_state where label = 'before stale saves';
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:15:00+08:00',false,2)))->>'ok',
  'true', 'A-3 save succeeds with the fresh expected tuple');
select is((select source_court_no from public.schedule_draft_matches where match_id = pg_temp.id(101)),
  2, 'A-3 fresh save captures the board position');
select is(pg_temp.save_changes(jsonb_build_array(
    pg_temp.change(101,2,'2026-12-12T10:00:00+08:00',false,1,'2026-12-12T09:15:00+08:00'),
    pg_temp.change(102,1,'2026-12-12T09:15:00+08:00',false,2,'2026-12-12T10:00:00+08:00')))->>'count',
  '2', 'A-3 both swap rows use the fresh effective tuple');
select is((select jsonb_agg(jsonb_build_array(court_no, scheduled_at at time zone 'Asia/Taipei') order by match_id)
    from public.schedule_draft_matches where tournament_id = pg_temp.id(10)),
  '[[2,"2026-12-12T10:00:00"],[1,"2026-12-12T09:15:00"]]'::jsonb,
  'A-3 the draft contains both swapped positions');
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    101,2,'2026-12-12T10:00:00+08:00',true,2,'2026-12-12T10:00:00+08:00')))->>'ok',
  'true', 'A-3 save a lock at the fresh effective position');
select ok(schedule_locked and court_no = 2 and scheduled_at = '2026-12-12T10:00:00+08:00'
    and source_court_no = 2 and source_scheduled_at = '2026-12-12T09:00:00+08:00' and not source_schedule_locked,
  'A-3 the lock changes only the effective lock flag')
from public.schedule_draft_matches where match_id = pg_temp.id(101);
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-3 clear the draft between scenarios');
select is(pg_temp.adjust_first(1)->>'ok', 'true', 'A-3 restore the fixture through the board RPC');

-- A-4: Effective lock requires a separate unlock request before movement.
update public.matches set schedule_locked = true where id = pg_temp.id(101);
insert into saved_state values ('before locked saves', pg_temp.state());
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    101,2,'2026-12-12T09:15:00+08:00',requested_lock,1,'2026-12-12T09:00:00+08:00',true))),
  jsonb_build_object('ok',false,'code','schedule_locked','match_ids',jsonb_build_array(pg_temp.id(101))),
  'A-4 cannot move a fixed match with requested lock ' || requested_lock::text)
from (values (true), (false)) requests(requested_lock);
select is(pg_temp.state(), value, 'A-4 rejected moves leave the draft and live schedule unchanged')
from saved_state where label = 'before locked saves';
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    101,1,'2026-12-12T09:00:00+08:00',false,1,'2026-12-12T09:00:00+08:00',true)))->>'ok',
  'true', 'A-4 save the unlock');
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:15:00+08:00')))->>'ok',
  'true', 'A-4 move after the effective unlock');
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    101,2,'2026-12-12T09:15:00+08:00',true,2,'2026-12-12T09:15:00+08:00')))->>'ok',
  'true', 'A-4 save the final lock');

-- A-5: Nonowner, missing tournament and missing UID use the same envelope.
insert into saved_state values ('before unauthorized requests', pg_temp.state());
with requests(rpc_name, arguments) as (values
  ('save', format(',0,%L', jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:30:00+08:00')))),
  ('remove', format(',0,array[%L::uuid]', pg_temp.id(101))),
  ('discard', ',0'), ('apply', ',0,0')
)
select is(pg_temp.rpc(format('select public.%s_schedule_draft%s_v1(%L%s)',
    rpc_name, case when rpc_name = 'remove' then '_matches' else '' end, pg_temp.id(t), arguments), actor),
  '{"ok":false,"code":"not_found"}'::jsonb, 'A-5 ' || rpc_name || ' ' || scenario)
from requests cross join (values (10,2,'nonowner'), (999,2,'missing tournament'), (10,null,'missing UID'))
  identities(t, actor, scenario);
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(103,2,'2026-12-12T09:30:00+08:00'))),
  '{"ok":false,"code":"not_found"}'::jsonb, 'A-5 foreign match is indistinguishable from missing');
select is(pg_temp.state(), value, 'A-5 rejected requests leave the existing draft and schedule unchanged')
from saved_state where label = 'before unauthorized requests';

-- A-6: Catalog ACLs plus actual owner visibility through RLS.
select ok(p.proowner = 'postgres'::regrole and p.prosecdef and p.proconfig = array['search_path=""']
    and has_function_privilege('authenticated', p.oid, 'EXECUTE')
    and not has_function_privilege('anon', p.oid, 'EXECUTE')
    and not has_function_privilege('service_role', p.oid, 'EXECUTE')
    and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
      where a.grantee = 0 and a.privilege_type = 'EXECUTE'),
  'A-6 RPC security and ACL: ' || signature)
from (values ('public.save_schedule_draft_v1(uuid,bigint,jsonb)'),
  ('public.remove_schedule_draft_matches_v1(uuid,bigint,uuid[])'),
  ('public.discard_schedule_draft_v1(uuid,bigint)'), ('public.apply_schedule_draft_v1(uuid,bigint,bigint)')) rpc(signature)
left join pg_proc p on p.oid = to_regprocedure(signature);
select ok(c.relowner = 'postgres'::regrole and c.relrowsecurity and not c.relforcerowsecurity
    and has_table_privilege('authenticated', c.oid, 'SELECT')
    and not has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_table_privilege('anon', c.oid, 'SELECT')
    and not has_table_privilege('service_role', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not exists (select 1 from aclexplode(coalesce(c.relacl, acldefault('r',c.relowner))) a where a.grantee = 0)
    and not exists (select 1 from pg_publication_tables pt where pt.schemaname = 'public' and pt.tablename = c.relname),
  'A-6 table security, ACL and publication: ' || relation)
from (values ('public.schedule_drafts'), ('public.schedule_draft_matches')) tables(relation)
left join pg_class c on c.oid = to_regclass(relation);
select is(pg_temp.rpc($query$select jsonb_build_array(
    (select count(*) from public.schedule_drafts), (select count(*) from public.schedule_draft_matches))$query$, 2),
  '[0,0]'::jsonb, 'A-6 RLS denies the foreign organizer both draft tables');
select is(pg_temp.rpc($query$select jsonb_build_array(
    (select count(*) from public.schedule_drafts), (select count(*) from public.schedule_draft_matches))$query$),
  '[1,1]'::jsonb, 'A-6 the owner can read both draft tables');
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-6 discard leaves an empty draft header');
update public.matches set schedule_locked = false where id = pg_temp.id(101);

-- A-7: Closed input types, timestamp validation, and size/count boundaries.
insert into saved_state values ('before invalid input', pg_temp.state());
with base as (select pg_temp.change(101,2,'2026-12-12T09:30:00+08:00') as change)
select is(pg_temp.save_changes(payload)->>'code', 'invalid_payload', 'A-7 ' || scenario)
from base cross join lateral (values
  ('SQL NULL array', null::jsonb), ('object instead of array', '{}'::jsonb), ('empty array', '[]'::jsonb),
  ('array entry is not an object', '[null]'::jsonb),
  ('missing key', jsonb_build_array(change - 'expected_schedule_locked')),
  ('extra key', jsonb_build_array(change || '{"extra":false}'::jsonb)),
  ('invalid UUID', jsonb_build_array(change || '{"match_id":"bad"}'::jsonb)),
  ('invalid court', jsonb_build_array(change || '{"court_no":1.5}'::jsonb)),
  ('invalid expected court', jsonb_build_array(change || '{"expected_court_no":0}'::jsonb)),
  ('target lock is not boolean', jsonb_build_array(change || '{"schedule_locked":"true"}'::jsonb)),
  ('expected lock is not boolean', jsonb_build_array(change || '{"expected_schedule_locked":null}'::jsonb)),
  ('missing timezone', jsonb_build_array(change || '{"scheduled_at":"2026-12-12T09:30:00"}'::jsonb)),
  ('infinity', jsonb_build_array(change || '{"scheduled_at":"infinity"}'::jsonb)),
  ('now', jsonb_build_array(change || '{"expected_scheduled_at":"now"}'::jsonb)),
  ('impossible date', jsonb_build_array(change || '{"scheduled_at":"2026-02-30T09:30:00+08:00"}'::jsonb)),
  ('seconds not zero', jsonb_build_array(change || '{"expected_scheduled_at":"2026-12-12T09:00:07Z"}'::jsonb)),
  ('nonzero fractional seconds', jsonb_build_array(change || '{"scheduled_at":"2026-12-12T09:30:00.001Z"}'::jsonb)),
  ('duplicate match ID', jsonb_build_array(change,change))
) invalid(scenario, payload);
-- A scale-bearing integer still passes atomic_score_int_v1. This makes the
-- payload exceed 8 MiB without failing its row count, keys, types or ID uniqueness.
with oversized as (
  select jsonb_agg(pg_temp.change(n,1,'2026-12-12T09:00:00+08:00',true) ||
    jsonb_build_object('court_no', court, 'expected_court_no', court)) as changes
  from generate_series(10000,10499) n
  cross join (select ('1.' || repeat('0',9000))::numeric as court) padded
)
select is(pg_temp.save_changes(changes)->>'code', 'invalid_payload', 'A-7 valid array shape over 8 MiB') from oversized;
with batch as (select jsonb_agg(pg_temp.change(n,1,'2026-12-12T09:00:00+08:00',true) order by n) as changes
  from generate_series(10000,30000) n)
select is(pg_temp.save_changes(payload)->>'code', expected, 'A-7 ' || scenario)
from batch cross join lateral (values
  (changes - 20000, 'not_found', '20,000 complete changes pass validation before tenant-scoped lookup'),
  (changes, 'invalid_payload', '20,001 changes exceed the match limit')
) cases(payload, expected, scenario);
select is(pg_temp.rpc(format('select %s', statement))->>'code', 'invalid_payload', 'A-7 ' || scenario)
from (values
  ('missing save version', format('public.save_schedule_draft_v1(%L,null,%L)', pg_temp.id(10),
    jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:30:00+08:00')))),
  ('max save version', format('public.save_schedule_draft_v1(%L,9223372036854775807,%L)', pg_temp.id(10),
    jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:30:00+08:00')))),
  ('max remove version', format('public.remove_schedule_draft_matches_v1(%L,9223372036854775807,array[%L::uuid])',
    pg_temp.id(10), pg_temp.id(101))),
  ('duplicate remove IDs', format('public.remove_schedule_draft_matches_v1(%L,0,array[%L::uuid,%L::uuid])',
    pg_temp.id(10), pg_temp.id(101), pg_temp.id(101))),
  ('null remove ID', format('public.remove_schedule_draft_matches_v1(%L,0,array[null::uuid])', pg_temp.id(10))),
  ('empty remove array', format('public.remove_schedule_draft_matches_v1(%L,0,array[]::uuid[])', pg_temp.id(10))),
  ('missing discard version', format('public.discard_schedule_draft_v1(%L,null)', pg_temp.id(10))),
  ('missing apply version', format('public.apply_schedule_draft_v1(%L,0,null)', pg_temp.id(10))),
  ('missing apply revision', format('public.apply_schedule_draft_v1(%L,null,0)', pg_temp.id(10))),
  ('max apply revision', format('public.apply_schedule_draft_v1(%L,9223372036854775807,0)', pg_temp.id(10)))
) invalid(scenario, statement);
select is(pg_temp.state(), value, 'A-7 invalid inputs do not mutate drafts or the schedule')
from saved_state where label = 'before invalid input';

-- A-8: Apply with and without an already queued change event for this match.
create function pg_temp.check_apply(queued boolean) returns setof text language plpgsql as $$
declare
  before_revision bigint;
  before_version bigint;
  before_outbox jsonb;
  reply jsonb;
  from_court integer := case when queued then 2 else 1 end;
  to_court integer := case when queued then 1 else 2 end;
  from_time text := case when queued then '2026-12-12T09:30:00+08:00' else '2026-12-12T09:00:00+08:00' end;
  to_time text := case when queued then '2026-12-12T09:00:00+08:00' else '2026-12-12T09:30:00+08:00' end;
  label text := case when queued then 'A-8 queued outbox' else 'A-8 empty outbox' end;
begin
  if queued then
    insert into public.push_outbox (kind, tournament_id, match_id, not_before, prev_court_no, prev_scheduled_at)
    values ('match_changed', pg_temp.id(10), pg_temp.id(101), now() + interval '1 hour', to_court, to_time::timestamptz);
    return next is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
      101,from_court,from_time,false,from_court,from_time,true)))->>'ok',
      'true', label || ' saves an unlock before moving');
  end if;
  return next is((select count(*) from public.push_outbox where tournament_id = pg_temp.id(10)),
    case when queued then 1 else 0 end::bigint, label || ' starts with the expected rows');
  return next is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    101,to_court,to_time,not queued,from_court,from_time,false)))->>'ok', 'true', label || ' save');
  before_revision := pg_temp.revision();
  before_version := pg_temp.draft_version();
  before_outbox := pg_temp.outbox();
  reply := pg_temp.apply_draft();
  return next is(reply, jsonb_build_object('ok',true,'revision',before_revision + 1,
    'version',before_version + 1,'applied',1), label || ' apply reply');
  return next ok(exists (select 1 from public.matches where id = pg_temp.id(101)
      and (court_no,scheduled_at,schedule_locked) = (to_court,to_time::timestamptz,not queued)),
    label || ' writes the three live fields together');
  return next is(pg_temp.revision(), before_revision + 1, label || ' bumps the live revision exactly once');
  return next is(pg_temp.draft_version(), before_version + 1, label || ' bumps the draft version exactly once');
  return next is((select count(*) from public.schedule_draft_matches where tournament_id = pg_temp.id(10)),
    0::bigint, label || ' clears the draft rows');
  return next is(pg_temp.outbox(), before_outbox, label || ' preserves every outbox row and field');
end;
$$;
delete from public.push_outbox where tournament_id = pg_temp.id(10);
select * from pg_temp.check_apply(false);
select * from pg_temp.check_apply(true);
delete from public.push_outbox where tournament_id = pg_temp.id(10);

-- A-9: All six independent movement guards, plus a swap with a protected target.
create function pg_temp.set_protection(match_number integer, protection text) returns void language plpgsql as $$
begin
  delete from public.match_calls where match_id = pg_temp.id(match_number);
  update public.matches
  set status = (case when protection in ('playing','done') then protection else 'pending' end)::public.match_status,
    score_a = case when protection = 'score' then 1 end,
    score_b = null,
    end_scores = case when protection = 'ends' then '[[1,0]]'::jsonb end,
    actual_started_at = case when protection = 'started' then '2026-12-12T09:00:00+08:00'::timestamptz end
  where id = pg_temp.id(match_number);
  if protection = 'called' then perform pg_temp.mark_called(match_number); end if;
end;
$$;
create function pg_temp.check_conflicts(expected jsonb, label text) returns setof text language plpgsql as $$
declare
  before_state jsonb := pg_temp.state();
begin
  return next is(pg_temp.apply_draft(),
    jsonb_build_object('ok',false,'code','draft_conflicts','conflicts',expected), label || ' conflict reply');
  return next is(pg_temp.state(), before_state, label || ' leaves the whole draft and schedule untouched');
end;
$$;
create function pg_temp.check_protected(protection text) returns setof text language plpgsql as $$
begin
  perform pg_temp.set_protection(101, protection);
  return query select * from pg_temp.check_conflicts(
    jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(101),'reason','not_movable')), 'A-9 ' || protection);
end;
$$;
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:30:00+08:00')))->>'ok',
  'true', 'A-9 prepare a draft move before protection changes');
select checks.* from (values ('called'), ('playing'), ('done'), ('score'), ('ends'), ('started')) protections(protection)
cross join lateral pg_temp.check_protected(protection) checks;
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-9 discard the single move');
select pg_temp.set_protection(101, 'none');
select is(pg_temp.save_changes(jsonb_build_array(
    pg_temp.change(101,2,'2026-12-12T10:00:00+08:00'),
    pg_temp.change(102,1,'2026-12-12T09:00:00+08:00',false,2,'2026-12-12T10:00:00+08:00')))->>'ok',
  'true', 'A-9 prepare the swap');
select pg_temp.set_protection(102, 'started');
select * from pg_temp.check_conflicts(
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(102),'reason','not_movable')), 'A-9 swap target already started');
select pg_temp.set_protection(102, 'none');
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-9 clear the rejected swap');

-- A-10: Lock-only draft applies once the match has been called.
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:00:00+08:00',true)))->>'ok',
  'true', 'A-10 prepare a lock-only draft');
select pg_temp.mark_called(101);
select is(pg_temp.apply_draft()->>'applied', '1', 'A-10 apply a lock-only row with an active call');
select ok(m.schedule_locked and (m.court_no,m.scheduled_at) = (1,'2026-12-12T09:00:00+08:00'::timestamptz)
    and c.court_no = 1, 'A-10 position and active call remain in place')
from public.matches m join public.match_calls c on c.match_id = m.id where m.id = pg_temp.id(101);
select pg_temp.set_protection(101, 'none');
update public.matches set schedule_locked = false where id = pg_temp.id(101);

-- A-11: Board placement and live lock changes are both source changes.
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:30:00+08:00')))->>'ok',
  'true', 'A-11 prepare a move');
select is(pg_temp.adjust_first(2)->>'ok', 'true', 'A-11 move the live match through the board RPC');
select * from pg_temp.check_conflicts(
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(101),'reason','source_changed')), 'A-11 board position');
create temporary table remove_request as
select format('select public.remove_schedule_draft_matches_v1(%L,%s,array[%L::uuid,%L::uuid])',
  pg_temp.id(10), pg_temp.draft_version(), pg_temp.id(101), pg_temp.id(999)) as statement,
  pg_temp.draft_version() as version, pg_temp.state() - 'header' - 'draft' as live;
select is(pg_temp.rpc(statement), jsonb_build_object('ok',true,'version',version + 1,'count',0),
  'A-11 remove the conflicted draft row while ignoring an absent row') from remove_request;
select is(pg_temp.state() - 'header' - 'draft', live, 'A-11 remove preserves the newer live position and outbox') from remove_request;
select is(pg_temp.rpc(statement)->>'code', 'stale_draft', 'A-11 remove uses the version CAS') from remove_request;
select is(pg_temp.adjust_first(1)->>'ok', 'true', 'A-11 restore the live position for the next case');
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:00:00+08:00',true)))->>'ok',
  'true', 'A-11 prepare a lock-only draft');
update public.matches set schedule_locked = true where id = pg_temp.id(101);
select * from pg_temp.check_conflicts(
  jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(101),'reason','source_changed')), 'A-11 lock-only source');
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-11 clear the draft');
update public.matches set schedule_locked = false where id = pg_temp.id(101);

-- A-12: Division court and local time-window validation, including disabled courts.
create function pg_temp.check_placement(court integer, start_at text, label text)
returns setof text language plpgsql as $$
begin
  return next is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,court,start_at)))->>'ok',
    'true', label || ' saves for apply-time validation');
  return query select * from pg_temp.check_conflicts(
    jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(101),'reason','invalid_placement')), label);
  perform pg_temp.discard_draft();
end;
$$;
select * from pg_temp.check_placement(3, '2026-12-12T09:00:00+08:00', 'A-12 unallocated court');
-- A division override takes precedence over the wider event-day window.
select * from pg_temp.check_placement(1, '2026-12-12T12:00:00+08:00', 'A-12 exclusive division end time');
insert into public.court_disables (tournament_id,court_no,disabled_by) values (pg_temp.id(10),2,pg_temp.id(1));
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:00:00+08:00')))->>'ok',
  'true', 'A-12 save on an allocated disabled court');
select is(pg_temp.apply_draft()->>'ok', 'true', 'A-12 apply an uncalled pending match on a disabled court');
select is((select court_no from public.matches where id = pg_temp.id(101)), 2, 'A-12 live match uses the disabled court');
select is(pg_temp.rpc(format('select public.call_matches_v1(%L,%s,%L)', pg_temp.id(10), pg_temp.revision(),
    jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(101),'court_no',2))))->'conflicts'->0->'reasons',
  '["court_unavailable"]'::jsonb, 'A-12 the existing call RPC still rejects the disabled court');
delete from public.court_disables where tournament_id = pg_temp.id(10);
select is(pg_temp.adjust_first(1)->>'ok', 'true', 'A-12 restore the fixture for the next case');

-- A-13: Collect all affected matches and sort independently of request order.
select is(pg_temp.save_changes(jsonb_build_array(
    pg_temp.change(102,3,'2026-12-12T10:00:00+08:00',false,2,'2026-12-12T10:00:00+08:00'),
    pg_temp.change(101,1,'2026-12-12T09:30:00+08:00')))->>'ok',
  'true', 'A-13 store the draft in reverse match order');
select is(pg_temp.adjust_first(2)->>'ok', 'true', 'A-13 invalidate the first source tuple');
select * from pg_temp.check_conflicts(jsonb_build_array(
  jsonb_build_object('match_id',pg_temp.id(101),'reason','source_changed'),
  jsonb_build_object('match_id',pg_temp.id(102),'reason','invalid_placement')), 'A-13 sorted conflict list');
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-13 clear the rejected rows');
select is(pg_temp.adjust_first(1)->>'ok', 'true', 'A-13 restore the fixture for overlap cases');

-- A-14: Active neighbors are hard conflicts, with the adjust RPC response shape.
create function pg_temp.check_overlap(called boolean, started boolean, label text)
returns setof text language plpgsql as $$
declare before_state jsonb := pg_temp.state();
begin
  return next is(pg_temp.apply_draft(), jsonb_build_object(
    'version',1,'ok',false,'code','court_overlap_active',
    'match',jsonb_build_object('stage_id',pg_temp.id(30),'match_key','rr:g1:r1:m1','match_id',pg_temp.id(101)),
    'other_match',jsonb_build_object('stage_id',pg_temp.id(30),'match_key','rr:g1:r1:m2','match_id',pg_temp.id(102)),
    'blocked_matches',jsonb_build_array(jsonb_build_object('match_id',pg_temp.id(102),'called',called,'started',started))),
    label || ' returns the active overlap details');
  return next is(pg_temp.state(), before_state, label || ' changes nothing');
end;
$$;
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,2,'2026-12-12T10:00:00+08:00')))->>'ok',
  'true', 'A-14 prepare overlapping move');
select pg_temp.set_protection(102, 'called');
select * from pg_temp.check_overlap(true, false, 'A-14 called neighbor outside draft');
select is(pg_temp.save_changes(jsonb_build_array(
    pg_temp.change(101,2,'2026-12-12T10:00:00+08:00',true,2,'2026-12-12T10:00:00+08:00')))->>'ok',
  'true', 'A-14 fix the moved match at its proposed location');
select * from pg_temp.check_overlap(true, false, 'A-14 moved fixed draft row');
select pg_temp.set_protection(102, 'playing');
select * from pg_temp.check_overlap(false, true, 'A-14 playing neighbor outside draft');
select pg_temp.set_protection(102, 'called');
select is(pg_temp.save_changes(jsonb_build_array(
    pg_temp.change(102,2,'2026-12-12T10:00:00+08:00',true,2,'2026-12-12T10:00:00+08:00')))->>'ok',
  'true', 'A-14 include the called neighbor as a lock-only row with a fixed target');
select * from pg_temp.check_overlap(true, false, 'A-14 called fixed draft row');
select pg_temp.set_protection(102, 'none');
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-14 clear the overlapping draft');
select is(pg_temp.save_changes(jsonb_build_array(
    pg_temp.change(101,2,'2026-12-12T10:00:00+08:00'),
    pg_temp.change(102,1,'2026-12-12T09:00:00+08:00',false,2,'2026-12-12T10:00:00+08:00')))->>'ok',
  'true', 'A-14 save a two-row swap');
select is(pg_temp.apply_draft()->>'applied', '2', 'A-14 apply both placements together');
select is((select jsonb_agg(jsonb_build_array(court_no,scheduled_at) order by id) from public.matches
    where tournament_id = pg_temp.id(10)),
  jsonb_build_array(jsonb_build_array(2,'2026-12-12T10:00:00+08:00'::timestamptz),
    jsonb_build_array(1,'2026-12-12T09:00:00+08:00'::timestamptz)), 'A-14 both rows reach their swapped positions');

-- A-15: Precedence when stale revision, stale version and empty draft overlap.
insert into saved_state values ('before stale apply', pg_temp.state());
select is(pg_temp.apply_draft(pg_temp.revision()-1,pg_temp.draft_version()-1)->>'code',
  'stale_revision', 'A-15 stale revision takes precedence');
select is(pg_temp.apply_draft(pg_temp.revision(),pg_temp.draft_version()-1)->>'code',
  'stale_draft', 'A-15 stale draft version precedes empty draft');
select is(pg_temp.apply_draft()->>'code', 'empty_draft', 'A-15 valid tokens report the empty draft');
select is(pg_temp.rpc(format('select public.apply_schedule_draft_v1(%L,null,0)',pg_temp.id(999)),2)->>'code',
  'invalid_payload', 'A-15 invalid input precedes not found');
select is(pg_temp.rpc(format('select public.apply_schedule_draft_v1(%L,0,0)',pg_temp.id(11)))->>'code',
  'not_found', 'A-15 ownership precedes unpublished and stale tokens');
select is(pg_temp.rpc(format('select public.apply_schedule_draft_v1(%L,0,0)',pg_temp.id(11)),2)->>'code',
  'tournament_not_published', 'A-15 unpublished precedes stale tokens');
select is(pg_temp.discard_draft(pg_temp.draft_version()-1)->>'code', 'stale_draft', 'A-15 discard uses the version CAS');
select is(pg_temp.rpc(format('select %s', statement), 1, true), '{"ok":false,"code":"invalid_transaction_state"}'::jsonb,
  'A-15 same-transaction marker blocks ' || operation)
from (values
  ('save', format('public.save_schedule_draft_v1(%L,%s,%L)', pg_temp.id(10), pg_temp.draft_version(),
    jsonb_build_array(pg_temp.change(101,1,'2026-12-12T09:00:00+08:00')))),
  ('remove', format('public.remove_schedule_draft_matches_v1(%L,%s,array[%L::uuid])',
    pg_temp.id(10), pg_temp.draft_version(), pg_temp.id(101))),
  ('discard', format('public.discard_schedule_draft_v1(%L,%s)', pg_temp.id(10), pg_temp.draft_version())),
  ('apply', format('public.apply_schedule_draft_v1(%L,%s,%s)', pg_temp.id(10), pg_temp.revision(), pg_temp.draft_version()))
) marked(operation, statement);
select is(pg_temp.state(), value, 'A-15 rejected operations do not change stored state')
from saved_state where label = 'before stale apply';

-- A-18: Combine a cross-day move and a swap without renumbering.
insert into saved_state values ('number map',
  (select jsonb_object_agg(id,match_no) from public.matches where tournament_id = pg_temp.id(10)));
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    102,1,'2026-12-13T09:00:00+08:00',false,1,'2026-12-12T09:00:00+08:00')))->>'ok',
  'true', 'A-18 save a cross-day move');
select is(pg_temp.apply_draft()->>'applied', '1', 'A-18 apply the cross-day move');
select is((select array_agg(match_no order by scheduled_at) from public.matches where tournament_id = pg_temp.id(10)),
  array[9,2], 'A-18 the cross-day move puts match numbers out of time order');
select is((select jsonb_object_agg(id,match_no) from public.matches where tournament_id = pg_temp.id(10)),
  value, 'A-18 every match retains its number after the cross-day move')
from saved_state where label = 'number map';
select is(pg_temp.save_changes(jsonb_build_array(
    pg_temp.change(101,1,'2026-12-13T09:00:00+08:00',false,2,'2026-12-12T10:00:00+08:00'),
    pg_temp.change(102,2,'2026-12-12T10:00:00+08:00',false,1,'2026-12-13T09:00:00+08:00')))->>'ok',
  'true', 'A-18 save a swap across both days');
select is(pg_temp.apply_draft()->>'applied', '2', 'A-18 apply the swap');
select is((select jsonb_object_agg(id,match_no) from public.matches where tournament_id = pg_temp.id(10)),
  value, 'A-18 every match retains its number after the swap')
from saved_state where label = 'number map';

-- A-16: Real cancellation and publication, with new IDs after regeneration.
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    101,1,'2026-12-13T09:30:00+08:00',false,1,'2026-12-13T09:00:00+08:00')))->>'ok',
  'true', 'A-16 leave a draft before cancellation');
create temporary table old_tokens as select pg_temp.revision() as revision, pg_temp.draft_version() as version;
select is(pg_temp.rpc(format('select public.cancel_tournament(%L,%s,%L)',
    pg_temp.id(10), pg_temp.revision(), 'Draft fixture'))->>'ok', 'true', 'A-16 cancel through the real RPC');
select is((select count(*) from public.schedule_draft_matches where tournament_id = pg_temp.id(10)), 0::bigint,
  'A-16 deletion of official matches cascades to draft rows');
select is(pg_temp.draft_version(), version, 'A-16 cancellation preserves the header version') from old_tokens;
select is(pg_temp.apply_draft(revision,version)->>'code', 'tournament_not_published',
  'A-16 old apply request sees the cancelled state first') from old_tokens;
select is(pg_temp.discard_draft(version), jsonb_build_object('ok',true,'version',version+1),
  'A-16 discard works while cancelled') from old_tokens;

insert into public.stages (id,tournament_id,division_id,stage_order,name,format,config)
values (pg_temp.id(32),pg_temp.id(10),pg_temp.id(20),2,'Swiss','swiss',
  '{"format":"swiss","roundCount":3,"pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,group_no,
  team_a_id,team_b_id,court_no,scheduled_at,exact_time,match_no) values
  (pg_temp.id(104),pg_temp.id(10),pg_temp.id(20),pg_temp.id(30),'rr:g1:r1:m1',1,1,
    pg_temp.id(60),pg_temp.id(61),1,'2026-12-12T09:00:00+08:00',true,1),
  (pg_temp.id(105),pg_temp.id(10),pg_temp.id(20),pg_temp.id(32),'swiss:r1:m1',1,null,
    pg_temp.id(62),pg_temp.id(63),1,'2026-12-12T10:00:00+08:00',true,2);
select is(pg_temp.rpc(format('select public.publish_tournament(%L,%s)',pg_temp.id(10),pg_temp.revision()))->>'ok',
  'true', 'A-16 publish the regenerated match through the real RPC');
select is(pg_temp.discard_draft(version+1), jsonb_build_object('ok',true,'version',version+2),
  'A-16 a page holding the version from before republication can discard') from old_tokens;
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(101,2,'2026-12-12T09:30:00+08:00')),version)->>'code',
  'not_found', 'A-16 a stale page cannot recreate a deleted match draft') from old_tokens;
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(104,2,'2026-12-12T09:30:00+08:00')))->>'ok',
  'true', 'A-16 another page saves a new draft');
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(104,2,'2026-12-12T09:30:00+08:00')),version+2)->>'code',
  'stale_draft', 'A-16 old version loses the draft CAS with a current match ID') from old_tokens;
select is(pg_temp.discard_draft()->>'ok', 'true', 'A-16 clear the draft before the next round case');

-- A-17: A Swiss next-round pending row is inserted after the organizer saves.
select is(pg_temp.save_changes(jsonb_build_array(pg_temp.change(
    105,2,'2026-12-12T11:00:00+08:00',false,1,'2026-12-12T10:00:00+08:00')))->>'ok',
  'true', 'A-17 save a draft before the next Swiss round');
insert into public.matches (id,tournament_id,division_id,stage_id,match_key,round_no,
  team_a_id,team_b_id,court_no,scheduled_at,exact_time,match_no) values
  (pg_temp.id(106),pg_temp.id(10),pg_temp.id(20),pg_temp.id(32),'swiss:r2:m1',2,
    pg_temp.id(62),pg_temp.id(63),2,'2026-12-12T11:00:00+08:00',true,3);
insert into saved_state values
  ('Swiss next round', (select to_jsonb(m) from public.matches m where id = pg_temp.id(106))),
  ('Swiss outbox', pg_temp.outbox());
select is(pg_temp.apply_draft()->>'applied', '1', 'A-17 an uncalled pending overlap is allowed');
select is((select to_jsonb(m) from public.matches m where id = pg_temp.id(106)),
  value, 'A-17 the next-round row is preserved in full') from saved_state where label = 'Swiss next round';
select is(pg_temp.outbox(), value, 'A-17 apply leaves the post-insert outbox intact') from saved_state where label = 'Swiss outbox';

select * from finish();
rollback;
