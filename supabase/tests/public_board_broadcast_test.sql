begin;
select plan(77);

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

-- M18b (#181 slice S2, 20261023091000_public_board_broadcast.sql): writes to
-- matches/stages of a PUBLIC tournament send one empty private broadcast
-- `changed` on `board:<code>` per statement; only public codes may be read;
-- nobody may send; a failed notification never fails the write.
-- Plan: docs/public-board-181-plan.md §3 S2, acceptance 1 (R6, R7 in §12).
--
-- Run ONLY through the rollback runner (pgTAP is installed inside the same
-- rolled-back transaction when the DB does not have it):
--   printf 'create extension if not exists pgtap with schema extensions;\n' > /tmp/pgtap-prelude.sql
--   scripts/pgtap-rollback-run.sh /tmp/pgtap-prelude.sql supabase/tests/public_board_broadcast_test.sql
-- When M18b is not applied to the local DB yet, pass
-- supabase/migrations/20261023091000_public_board_broadcast.sql before the test.
--
-- realtime.send (local Realtime v2.120.3) adds an `id` key to the payload
-- when it has none; every payload assertion is "empty except `id`".
-- Every realtime.messages row written here rolls back with the transaction.

create function pg_temp.pb_id(n integer) returns uuid language sql immutable as $$
  select ('b1820000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid;
$$;

-- Notifications for this file's codes only.
create function pg_temp.board_rows() returns setof realtime.messages
language sql as $$
  select * from realtime.messages where topic like 'board:pb181b-tap-%' order by topic;
$$;
create function pg_temp.board_topics() returns text language sql as $$
  select coalesce(pg_catalog.string_agg(topic, ',' order by topic), '')
  from realtime.messages where topic like 'board:pb181b-tap-%';
$$;
create function pg_temp.clear_board() returns void language sql as $$
  delete from realtime.messages where topic like 'board:pb181b-tap-%';
$$;

-- Owner (u = 1) or stranger (u = 2) request context.
create function pg_temp.request(u integer) returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', pg_temp.pb_id(u)::text, true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', pg_temp.pb_id(u), 'role', 'authenticated')::text, true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

-- Run one statement as the authenticated owner, then return to postgres.
create function pg_temp.as_owner(sql text) returns void language plpgsql as $$
begin
  perform pg_temp.request(1);
  execute 'set local role authenticated';
  execute sql;
  execute 'reset role';
end;
$$;

-- Owner score entry through the real RPC (same payload shape as push_a_test).
create function pg_temp.owner_score(t integer, m integer, a integer, b integer)
returns jsonb language plpgsql as $$
declare revision bigint; payload jsonb; result jsonb;
begin
  select schedule_revision into revision from public.tournaments where id = pg_temp.pb_id(100 + t);
  select pg_catalog.jsonb_build_object('version', 1, 'target', pg_catalog.jsonb_build_object(
    'expected', pg_catalog.jsonb_build_object(
      'id', x.id, 'tournament_id', x.tournament_id, 'division_id', x.division_id,
      'stage_id', x.stage_id, 'match_key', x.match_key, 'team_a_id', x.team_a_id,
      'team_b_id', x.team_b_id, 'score_a', x.score_a, 'score_b', x.score_b,
      'end_scores', x.end_scores, 'status', x.status),
    'next', pg_catalog.jsonb_build_object(
      'score_a', a, 'score_b', b, 'end_scores', null, 'status', 'playing')))
  into payload
  from public.matches as x where x.id = pg_temp.pb_id(m);
  perform pg_temp.request(1);
  execute 'set local role authenticated';
  result := public.correct_match_score_v1(pg_temp.pb_id(100 + t), revision, payload);
  execute 'reset role';
  return result;
end;
$$;

-- Owner cancels a published tournament (the only owner path that deletes
-- matches while the tournament is still public; it unpublishes afterwards in
-- the same transaction).
create function pg_temp.owner_cancel(t integer) returns jsonb language plpgsql as $$
declare revision bigint; result jsonb;
begin
  select schedule_revision into revision from public.tournaments where id = pg_temp.pb_id(100 + t);
  perform pg_temp.request(1);
  execute 'set local role authenticated';
  result := public.cancel_tournament(pg_temp.pb_id(100 + t), revision, 'PB181B tap ' || t);
  execute 'reset role';
  return result;
end;
$$;

-- Rows of realtime.messages visible to `role` while realtime.topic = p_topic
-- (how Realtime authorises a private channel join). Counts only rows this
-- transaction inserted (inserted_at defaults to now() = transaction start), so
-- broadcasts left in the local DB by earlier runs do not change the result
-- (#217).
create function pg_temp.visible(p_role text, p_topic text) returns integer
language plpgsql as $$
declare n integer;
begin
  if p_role = 'authenticated' then perform pg_temp.request(2); end if;
  perform pg_catalog.set_config('realtime.topic', coalesce(p_topic, ''), true);
  execute pg_catalog.format('set local role %I', p_role);
  select pg_catalog.count(*)::integer into n from realtime.messages
  where inserted_at >= pg_catalog.now();
  execute 'reset role';
  perform pg_catalog.set_config('realtime.topic', '', true);
  return n;
end;
$$;

-- Client send on the private channel: insert as `role` with realtime.topic set.
create function pg_temp.client_send(p_role text, p_topic text) returns void
language plpgsql as $$
begin
  if p_role = 'authenticated' then perform pg_temp.request(2); end if;
  perform pg_catalog.set_config('realtime.topic', p_topic, true);
  execute pg_catalog.format('set local role %I', p_role);
  insert into realtime.messages (topic, extension, event, payload, private)
  values (p_topic, 'broadcast', 'changed', '{}'::jsonb, true);
end;
$$;

-- == Catalog: functions =======================================================
select is(
  (select pg_catalog.string_agg(proname || ':' || pg_catalog.pg_get_userbyid(proowner) || ':'
     || prosecdef::text || ':' || provolatile::text || ':' || proconfig::text, ',' order by proname)
   from pg_catalog.pg_proc
   where pronamespace = 'private'::regnamespace
     and proname in ('notify_public_board', 'public_board_send_v1', 'public_board_topic_ok')),
  'notify_public_board:postgres:true:v:{"search_path=\"\""},'
  || 'public_board_send_v1:postgres:true:v:{"search_path=\"\""},'
  || 'public_board_topic_ok:postgres:true:s:{"search_path=\"\""}',
  'three private functions: owner postgres, SECURITY DEFINER, search_path="", topic check stable'
);
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_proc
   where proname in ('notify_public_board', 'public_board_send_v1', 'public_board_topic_ok')),
  3, 'no overloads and no copies in other schemas'
);
select is(
  pg_catalog.pg_get_function_identity_arguments('private.public_board_send_v1(text)'::regprocedure),
  'topic text', 'wrapper takes exactly one text topic'
);
select is(
  pg_catalog.pg_get_function_identity_arguments('private.public_board_topic_ok(text)'::regprocedure),
  'p_topic text', 'topic check takes exactly one text topic'
);
select ok(
  (select pg_catalog.strpos(prosrc, 'realtime.send(') > 0
     and pg_catalog.strpos(prosrc, '''{}''::jsonb') > 0
   from pg_catalog.pg_proc where oid = 'private.public_board_send_v1(text)'::regprocedure),
  'wrapper sends an empty jsonb through realtime.send'
);
select ok(
  (select pg_catalog.strpos(prosrc, 'realtime.send') = 0
     and pg_catalog.strpos(prosrc, 'private.public_board_send_v1(') > 0
     and pg_catalog.strpos(prosrc, 'exception when others') > 0
   from pg_catalog.pg_proc where oid = 'private.notify_public_board()'::regprocedure),
  'trigger function only sends through the wrapper and catches every error (R6, R7)'
);

create function pg_temp.acl(p regprocedure) returns text language sql stable as $$
  select coalesce(pg_catalog.string_agg(
     case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end
       || ':' || acl.privilege_type || ':' || acl.is_grantable::text, ','
     order by case when acl.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(acl.grantee)::text end), '')
  from pg_catalog.pg_proc as proc
  cross join lateral pg_catalog.aclexplode(proc.proacl) as acl
  where proc.oid = p;
$$;
select is(pg_temp.acl('private.notify_public_board()'), 'postgres:EXECUTE:false',
  'notify_public_board ACL: owner only');
select is(pg_temp.acl('private.public_board_send_v1(text)'), 'postgres:EXECUTE:false',
  'public_board_send_v1 ACL: owner only');
select is(pg_temp.acl('private.public_board_topic_ok(text)'),
  'anon:EXECUTE:false,authenticated:EXECUTE:false,postgres:EXECUTE:false',
  'public_board_topic_ok ACL: owner, anon, authenticated; no PUBLIC or service_role');

select ok(not pg_catalog.has_function_privilege('anon', 'private.notify_public_board()', 'EXECUTE'), 'anon cannot execute notify_public_board');
select ok(not pg_catalog.has_function_privilege('authenticated', 'private.notify_public_board()', 'EXECUTE'), 'authenticated cannot execute notify_public_board');
select ok(not pg_catalog.has_function_privilege('service_role', 'private.notify_public_board()', 'EXECUTE'), 'service_role cannot execute notify_public_board');
select ok(not pg_catalog.has_function_privilege('anon', 'private.public_board_send_v1(text)', 'EXECUTE'), 'anon cannot execute public_board_send_v1');
select ok(not pg_catalog.has_function_privilege('authenticated', 'private.public_board_send_v1(text)', 'EXECUTE'), 'authenticated cannot execute public_board_send_v1');
select ok(not pg_catalog.has_function_privilege('service_role', 'private.public_board_send_v1(text)', 'EXECUTE'), 'service_role cannot execute public_board_send_v1');
select ok(not pg_catalog.has_schema_privilege('anon', 'private', 'USAGE'), 'anon has no USAGE on schema private');
-- authenticated already had USAGE on private before M18b (an earlier
-- migration); M18b must not change the schema ACL at all.
select is(
  (select nspacl::text from pg_catalog.pg_namespace where nspname = 'private'),
  '{postgres=UC/postgres,authenticated=U/postgres}',
  'schema private ACL is unchanged by M18b (no new USAGE grant)'
);

-- == Catalog: triggers =========================================================
select is(
  (select pg_catalog.string_agg(
     trigger.tgrelid::regclass::text || '.' || trigger.tgname || ':'
       || (trigger.tgtype::integer & 1)::text            -- 0 = statement level
       || (trigger.tgtype::integer & 2)::text            -- 0 = AFTER
       || ':' || (trigger.tgtype::integer & 28)::text    -- 4 insert, 8 delete, 16 update
       || ':' || coalesce(trigger.tgoldtable::text, '-') || '/' || coalesce(trigger.tgnewtable::text, '-')
       || ':' || trigger.tgenabled::text,
     ',' order by trigger.tgrelid::regclass::text, trigger.tgname)
   from pg_catalog.pg_trigger as trigger
   where trigger.tgfoid = 'private.notify_public_board()'::regprocedure
     and trigger.tgrelid in ('public.matches'::regclass, 'public.stages'::regclass)),
  'matches.matches_notify_public_board_delete:00:8:old_rows/-:O,'
  || 'matches.matches_notify_public_board_insert:00:4:-/new_rows:O,'
  || 'matches.matches_notify_public_board_update:00:16:old_rows/new_rows:O,'
  || 'stages.stages_notify_public_board_delete:00:8:old_rows/-:O,'
  || 'stages.stages_notify_public_board_insert:00:4:-/new_rows:O,'
  || 'stages.stages_notify_public_board_update:00:16:old_rows/new_rows:O',
  'six AFTER statement triggers with transition tables, one event each, enabled'
);

-- == Catalog: realtime.messages policy =========================================
select is(
  (select pg_catalog.string_agg(policyname || ':' || permissive || ':' || cmd || ':' || roles::text, ',')
   from pg_catalog.pg_policies
   where schemaname = 'realtime' and tablename = 'messages' and policyname = 'public_board_broadcast_read'),
  'public_board_broadcast_read:PERMISSIVE:SELECT:{anon,authenticated}',
  'one permissive SELECT policy to anon and authenticated'
);
select ok(
  (select qual like '%extension = ''broadcast''::text%'
     and qual like '%private.public_board_topic_ok(%realtime.topic()%'
   from pg_catalog.pg_policies
   where schemaname = 'realtime' and policyname = 'public_board_broadcast_read'),
  'policy reads broadcast rows only, gated by public_board_topic_ok(realtime.topic())'
);
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_policies
   where schemaname = 'realtime' and tablename = 'messages' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')),
  0, 'no INSERT, UPDATE, DELETE or ALL policy on realtime.messages'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'realtime.messages'::regclass),
  'RLS is enabled on realtime.messages (not altered by M18b)'
);

-- == Fixture ===================================================================
-- Tournament 1 and 2: public. Tournament 3: published but not public.
-- Tournament 4: draft (not published, not public).
-- Children go in first; publish state is set last with triggers off (the
-- settings guard rejects child inserts once published).
insert into auth.users (id, email) values
  (pg_temp.pb_id(1), 'pb181b-tap-owner@example.test'),
  (pg_temp.pb_id(2), 'pb181b-tap-stranger@example.test');
insert into public.tournaments (id, owner_id, name, public_slug)
select pg_temp.pb_id(100 + n), pg_temp.pb_id(1), 'PB181B tap ' || n,
  (array['pb181b-tap-one', 'pb181b-tap-two', 'pb181b-tap-hidden', 'pb181b-tap-draft'])[n]
from pg_catalog.generate_series(1, 4) as n;
insert into public.divisions (id, tournament_id, name, division_order)
select pg_temp.pb_id(200 + n), pg_temp.pb_id(100 + n), 'Open', 1
from pg_catalog.generate_series(1, 4) as n;
insert into public.teams (id, tournament_id, division_id, name, team_no)
select pg_temp.pb_id(1000 + t * 10 + n), pg_temp.pb_id(100 + t), pg_temp.pb_id(200 + t), 'Team ' || n, n
from pg_catalog.generate_series(1, 4) as t cross join pg_catalog.generate_series(1, 4) as n;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
select pg_temp.pb_id(300 + n), pg_temp.pb_id(100 + n), pg_temp.pb_id(200 + n), 1, 'Round robin', 'round_robin',
  '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'
from pg_catalog.generate_series(1, 4) as n;
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, group_no, seed_in_stage)
select pg_temp.pb_id(100 + t), pg_temp.pb_id(200 + t), pg_temp.pb_id(300 + t), pg_temp.pb_id(1000 + t * 10 + n), 1, n
from pg_catalog.generate_series(1, 4) as t cross join pg_catalog.generate_series(1, 4) as n;
-- Matches 5t1..5t3 per tournament t (match ids 500 + t * 10 + m).
insert into public.matches (id, tournament_id, division_id, stage_id, match_key, round_no, group_no, team_a_id, team_b_id)
select pg_temp.pb_id(500 + t * 10 + m), pg_temp.pb_id(100 + t), pg_temp.pb_id(200 + t), pg_temp.pb_id(300 + t),
  'rr:g1:r' || m || ':m1', m, 1, pg_temp.pb_id(1000 + t * 10 + 1), pg_temp.pb_id(1000 + t * 10 + 1 + m)
from pg_catalog.generate_series(1, 4) as t cross join pg_catalog.generate_series(1, 3) as m;

select is(pg_temp.board_topics(), '', 'writes while no tournament is public send nothing');

set local session_replication_role = replica;
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id in (pg_temp.pb_id(101), pg_temp.pb_id(102));
update public.tournaments set is_public = false, published_at = pg_catalog.now()
where id = pg_temp.pb_id(103);
set local session_replication_role = origin;
select pg_temp.clear_board();

-- == Writes to a public tournament: one row each ==============================
-- (1) authenticated owner renames a stage (allowed after publish). #269 (M29):
--     owners can no longer UPDATE stages directly, so this goes through
--     update_stage_v1; the stages trigger still fires once.
select lives_ok(
  $$select pg_temp.as_owner('select pg_temp.owner_update_stage(''' || pg_temp.pb_id(301) || ''', null, ''Round robin 2'')')$$,
  'owner updates a stage of a public tournament through update_stage_v1'
);
select is(pg_temp.board_topics(), 'board:pb181b-tap-one', 'stage update: exactly one notification on board:<code>');
select is(
  (select pg_catalog.string_agg(event || ':' || extension || ':' || private::text || ':'
     || (payload - 'id')::text || ':' || (payload ? 'id')::text, ',') from pg_temp.board_rows()),
  'changed:broadcast:true:{}:true',
  'stage update: event changed, broadcast, private, payload empty except the system id'
);
select pg_temp.clear_board();

-- (2) authenticated owner, score entry through correct_match_score_v1.
select is(
  pg_temp.owner_score(1, 511, 7, 3) ->> 'ok', 'true',
  'owner enters a score through correct_match_score_v1'
);
select is(pg_temp.board_topics(), 'board:pb181b-tap-one', 'score RPC: exactly one notification');
select is(
  (select (payload - 'id')::text || ':' || private::text || ':' || event from pg_temp.board_rows()),
  '{}:true:changed', 'score RPC: payload carries no data'
);
select pg_temp.clear_board();

-- (3) DELETE of one match. authenticated has only SELECT on matches and no
--     owner RPC deletes single matches of a published tournament, so the
--     single-row case runs as postgres (the trigger fires for every writer);
--     the owner's real delete path, cancel_tournament, is case (9) below.
select lives_ok(
  $$delete from public.matches where id = pg_temp.pb_id(513)$$,
  'privileged delete of one match of a public tournament'
);
select is(pg_temp.board_topics(), 'board:pb181b-tap-one', 'match delete: exactly one notification');
select is(
  (select (payload - 'id')::text || ':' || private::text || ':' || event from pg_temp.board_rows()),
  '{}:true:changed', 'match delete: payload carries no data'
);
select pg_temp.clear_board();

-- (4) INSERT of a match into a public tournament (the owner path is
--     persist_swiss_round_v1; the trigger is the same for every writer).
select lives_ok(
  $$insert into public.matches (id, tournament_id, division_id, stage_id, match_key, round_no, group_no, team_a_id, team_b_id)
    values (pg_temp.pb_id(519), pg_temp.pb_id(101), pg_temp.pb_id(201), pg_temp.pb_id(301), 'rr:g1:r9:m1', 9, 1,
            pg_temp.pb_id(1012), pg_temp.pb_id(1013))$$,
  'insert of one match into a public tournament'
);
select is(pg_temp.board_topics(), 'board:pb181b-tap-one', 'match insert: exactly one notification');
select pg_temp.clear_board();

-- == One statement, many rows ================================================
select is(
  (select pg_catalog.count(*)::integer from public.matches where tournament_id = pg_temp.pb_id(101)),
  3, 'tournament 1 has three matches before the multi-row update'
);
select lives_ok(
  $$update public.matches set exact_time = exact_time where tournament_id = pg_temp.pb_id(101)$$,
  '(5) one statement updates three matches of one public tournament'
);
select is(
  (select pg_catalog.count(*)::integer || ':' || pg_temp.board_topics() from realtime.messages
   where topic like 'board:pb181b-tap-%'),
  '1:board:pb181b-tap-one', 'many rows of one tournament: exactly one notification row'
);
select pg_temp.clear_board();

select lives_ok(
  $$update public.matches set exact_time = exact_time
    where tournament_id in (pg_temp.pb_id(101), pg_temp.pb_id(102))$$,
  '(6) one statement updates matches of two public tournaments'
);
select is(
  (select pg_catalog.count(*)::integer || ':' || pg_temp.board_topics() from realtime.messages
   where topic like 'board:pb181b-tap-%'),
  '2:board:pb181b-tap-one,board:pb181b-tap-two',
  'two public tournaments in one statement: one notification row each'
);
select pg_temp.clear_board();

select lives_ok(
  $$delete from public.matches where id in (pg_temp.pb_id(521), pg_temp.pb_id(522), pg_temp.pb_id(531))$$,
  '(7) one statement deletes matches of a public and a non-public tournament'
);
select is(pg_temp.board_topics(), 'board:pb181b-tap-two', 'mixed statement: only the public tournament is notified');
select pg_temp.clear_board();

-- == (8) Non-public tournaments: nothing ======================================
select lives_ok(
  $$select pg_temp.as_owner('select pg_temp.owner_update_stage(''' || pg_temp.pb_id(303) || ''', null, ''Hidden 2'')')$$,
  'owner updates a stage of a published, non-public tournament'
);
select lives_ok(
  $$update public.matches set exact_time = exact_time where tournament_id = pg_temp.pb_id(103)$$,
  'matches of a published, non-public tournament are updated'
);
select lives_ok(
  $$delete from public.matches where id = pg_temp.pb_id(543)$$,
  'a match of a draft tournament is deleted'
);
select lives_ok(
  $$select pg_temp.as_owner('select pg_temp.owner_update_stage(''' || pg_temp.pb_id(304) || ''', null, ''Draft 2'')')$$,
  'owner updates a stage of a draft tournament'
);
select is(pg_temp.board_topics(), '', 'non-public tournaments: zero notifications');

-- == (9) Owner deletes the schedule of a public tournament ====================
-- cancel_tournament deletes matches and stage entries while the tournament
-- is still public, then unpublishes it in the same transaction. Each action
-- sends a notification to the old topic so the public page can refetch.
select is(
  pg_temp.owner_cancel(2) ->> 'ok', 'true',
  'owner cancels public tournament 2 (deletes its whole schedule)'
);
select is(
  (select pg_catalog.count(*)::integer from public.matches where tournament_id = pg_temp.pb_id(102)),
  0, 'cancel: every match of tournament 2 is deleted'
);
select is(
  (select pg_catalog.count(*)::integer || ':' || pg_temp.board_topics() from realtime.messages
   where topic like 'board:pb181b-tap-%'),
  '3:board:pb181b-tap-two,board:pb181b-tap-two,board:pb181b-tap-two',
  'cancel: exactly three notifications on board:<code>'
);
select pg_temp.clear_board();

-- == Topic check and read policy ==============================================
select is(private.public_board_topic_ok('board:pb181b-tap-one'), true, 'topic check: public code');
select is(private.public_board_topic_ok('board:pb181b-tap-hidden'), false, 'topic check: published non-public code');
select is(private.public_board_topic_ok('board:pb181b-tap-draft'), false, 'topic check: draft code');
select is(private.public_board_topic_ok('board:pb181b-tap-nosuch'), false, 'topic check: missing code');
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.unnest(array[
     null, '', 'board:', 'pb181b-tap-one', 'xboard:pb181b-tap-one', ' board:pb181b-tap-one',
     'BOARD:pb181b-tap-one', 'board:PB181B-TAP-ONE', 'board:pb181b-tap-one ', 'board:pb181b-tap-%',
     'board:pb181b_tap_one', 'board:short', 'board:' || pg_catalog.repeat('a', 65),
     'board:pb181b-tap-one,board:pb181b-tap-two', 'board:board:pb181b-tap-one'
   ]::text[]) as topic(value)
   where private.public_board_topic_ok(topic.value)),
  0, 'topic check: null, empty, unanchored, wrong case, wildcard, short, long and doubled topics are refused'
);

-- One broadcast row and one non-broadcast row on the public topic.
insert into realtime.messages (topic, extension, event, payload, private) values
  ('board:pb181b-tap-one', 'broadcast', 'changed', '{}', true),
  ('board:pb181b-tap-one', 'presence', 'sync', '{}', true);
-- A stand-in for a broadcast left by an earlier run (#217): it must not be
-- counted below.
insert into realtime.messages (topic, extension, event, payload, private, inserted_at)
values ('board:pb181b-tap-one', 'broadcast', 'changed', '{}', true,
        pg_catalog.now() - interval '1 millisecond');
select is(
  (select pg_catalog.count(*)::integer from realtime.messages
   where topic = 'board:pb181b-tap-one' and extension = 'broadcast'),
  2, 'setup: an older broadcast row sits on the public topic'
);
select is(pg_temp.visible('anon', 'board:pb181b-tap-one'), 1, 'anon may read a public topic (broadcast rows only)');
select is(pg_temp.visible('authenticated', 'board:pb181b-tap-one'), 1, 'logged-in non-owner may read a public topic (broadcast rows only)');
select is(pg_temp.visible('anon', 'board:pb181b-tap-hidden'), 0, 'anon may not read a non-public topic');
select is(pg_temp.visible('authenticated', 'board:pb181b-tap-hidden'), 0, 'logged-in non-owner may not read a non-public topic');
select is(pg_temp.visible('anon', 'board:pb181b-tap-nosuch'), 0, 'anon may not read a missing topic');
select is(pg_temp.visible('authenticated', 'board:pb181b-tap-nosuch'), 0, 'logged-in non-owner may not read a missing topic');
select is(pg_temp.visible('anon', 'board:PB181B-TAP-ONE'), 0, 'anon may not read a malformed topic');
select is(pg_temp.visible('authenticated', 'board:pb181b-tap-%'), 0, 'logged-in non-owner may not read a malformed topic');
select is(pg_temp.visible('anon', null), 0, 'anon reads nothing without a topic');

select throws_ok(
  $$select pg_temp.client_send('anon', 'board:pb181b-tap-one')$$,
  '42501', null, 'anon cannot send on the private channel (no INSERT policy)'
);
select throws_ok(
  $$select pg_temp.client_send('authenticated', 'board:pb181b-tap-one')$$,
  '42501', null, 'logged-in non-owner cannot send on the private channel (no INSERT policy)'
);
select pg_temp.clear_board();
delete from realtime.messages where topic = 'board:pb181b-tap-one';

-- == R6 / R7: a failing notification never fails the write ====================
savepoint failing_wrapper;
create or replace function private.public_board_send_v1(topic text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'injected';
end;
$$;
select throws_ok(
  $$select private.public_board_send_v1('board:pb181b-tap-one')$$,
  'P0001', 'injected', 'the stub wrapper really raises'
);
select lives_ok(
  $$select pg_temp.as_owner('select pg_temp.owner_update_stage(''' || pg_temp.pb_id(301) || ''', null, ''Round robin 3'')')$$,
  'stub raises: owner stage update still succeeds'
);
select is(
  (select name from public.stages where id = pg_temp.pb_id(301)), 'Round robin 3',
  'stub raises: the stage update is kept'
);
select is(
  pg_temp.owner_score(1, 512, 13, 5) ->> 'ok', 'true',
  'stub raises: owner score RPC still succeeds'
);
select is(
  (select score_a::text || '-' || score_b::text from public.matches where id = pg_temp.pb_id(512)), '13-5',
  'stub raises: the score is kept'
);
select lives_ok(
  $$delete from public.matches where id = pg_temp.pb_id(519)$$,
  'stub raises: single match delete still succeeds'
);
select is(
  (select pg_catalog.count(*)::integer from public.matches where id = pg_temp.pb_id(519)), 0,
  'stub raises: the delete is kept'
);
select is(
  pg_temp.owner_cancel(1) ->> 'ok', 'true',
  'stub raises: owner cancel_tournament (schedule delete) still succeeds'
);
select is(
  (select pg_catalog.count(*)::integer from public.matches where tournament_id = pg_temp.pb_id(101)), 0,
  'stub raises: the schedule delete is kept'
);
select is(pg_temp.board_topics(), '', 'stub raises: no notification rows');
rollback to savepoint failing_wrapper;

select is(
  (select pg_catalog.strpos(prosrc, 'injected') from pg_catalog.pg_proc
   where oid = 'private.public_board_send_v1(text)'::regprocedure),
  0, 'the real wrapper is back after the savepoint'
);

select * from finish();
rollback;
