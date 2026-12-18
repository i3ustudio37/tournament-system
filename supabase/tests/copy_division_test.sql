begin;
select no_plan();
-- Organizer v2 S06 (DIV2): public.copy_division_v1
-- (20261127090000_copy_division.sql). Contract:
-- docs/organizer-setup-impl-plan.md §5e「複製組別」pgTAP list and SR1-SR13.
--
-- Run ONLY through the rollback runner against a throwaway database
-- (plan §2 migration rule 0/4), never the shared local stack:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > "$TMPDIR/pgtap-prelude.sql"
--   <runner> "$TMPDIR/pgtap-prelude.sql" supabase/tests/copy_division_test.sql
--
-- Fixture (as postgres): owner O, other user X.
--   TA (O, draft)      days A_D1 (window 1, no override), A_D2 (windows 1-4);
--                      courts 1-3; divisions A1 '公開組' (D1 + D2 x4, courts 1-2,
--                      rules details, team, stage, entry, matches #1-#2,
--                      award places), A2 '全齡組' (no day, no court),
--                      A3 'U13', A4 '長青組'.
--   TN (O, draft)      name cases.
--   TB (O, draft)      B1; O's other tournament.
--   TX (X, draft)      X1.
--   TP (O, published)  P1.

create function pg_temp.id(p_kind text, n integer)
returns uuid language sql immutable set search_path = '' as $$
  select (case p_kind
    when 'user' then 'c0d60000'
    when 'tournament' then 'c0d61000'
    when 'division' then 'c0d62000'
    when 'day' then 'c0d63000'
    when 'court' then 'c0d64000'
    when 'stage' then 'c0d65000'
    when 'team' then 'c0d66000'
  end || '-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid
$$;

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
end;
$$;

create function pg_temp.begin_no_uid()
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('request.jwt.claim.sub', '', true);
  perform pg_catalog.set_config('request.jwt.claims', '{"role":"authenticated"}', true);
end;
$$;

create function pg_temp.rev(p_tournament uuid)
returns bigint language sql stable set search_path = '' as $$
  select tournament.schedule_revision from public.tournaments as tournament
  where tournament.id = p_tournament
$$;

-- Every resource row of the fixture tournaments, as one comparable value.
create function pg_temp.world()
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'divisions', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d) order by d.id), '[]')
                  from public.divisions as d where d.tournament_id::text like 'c0d61000-%'),
    'days', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a)
                     order by a.division_id, a.event_day_id, a.window_no), '[]')
             from public.division_days as a where a.tournament_id::text like 'c0d61000-%'),
    'courts', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a)
                       order by a.division_id, a.court_id), '[]')
               from public.division_courts as a where a.tournament_id::text like 'c0d61000-%')
  )
$$;

create function pg_temp.matches_of(p_tournament uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) order by m.id), '[]')
  from public.matches as m where m.tournament_id = p_tournament
$$;

create function pg_temp.resources_of(p_division uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'days', (select coalesce(pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(a.tournament_id, a.event_day_id, a.start_minute, a.end_minute, a.window_no)
                order by a.event_day_id, a.window_no), '[]')
             from public.division_days as a where a.division_id = p_division),
    'courts', (select coalesce(pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_array(a.tournament_id, a.court_id, a.court_no) order by a.court_id), '[]')
               from public.division_courts as a where a.division_id = p_division),
    'details', (select pg_catalog.jsonb_build_array(d.team_cap, d.play_format, d.play_format_custom,
                          d.target_distance_min, d.target_distance_max)
                from public.divisions as d where d.id = p_division)
  )
$$;

create function pg_temp.orders_except(p_tournament uuid, p_excluded uuid[])
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_object_agg(d.id::text, d.division_order), '{}')
  from public.divisions as d
  where d.tournament_id = p_tournament and not (d.id = any(p_excluded))
$$;

create temporary table results (name text primary key, value jsonb);
grant select, insert on results to authenticated;
create temporary table saved (name text primary key, value jsonb);
grant select on saved to authenticated;

-- 0. Fixture --------------------------------------------------------------------
insert into auth.users (id, email) values
  (pg_temp.id('user', 1), 'copy-division-owner@example.test'),
  (pg_temp.id('user', 2), 'copy-division-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  (pg_temp.id('tournament', 1), pg_temp.id('user', 1), 'S06 TA', 's06-copy-ta'),
  (pg_temp.id('tournament', 2), pg_temp.id('user', 1), 'S06 TN', 's06-copy-tn'),
  (pg_temp.id('tournament', 3), pg_temp.id('user', 1), 'S06 TB', 's06-copy-tb'),
  (pg_temp.id('tournament', 4), pg_temp.id('user', 2), 'S06 TX', 's06-copy-tx'),
  (pg_temp.id('tournament', 5), pg_temp.id('user', 1), 'S06 TP', 's06-copy-tp');
insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute) values
  (pg_temp.id('day', 1), pg_temp.id('tournament', 1), '2026-12-12', 1, 480, 1080),
  (pg_temp.id('day', 2), pg_temp.id('tournament', 1), '2026-12-13', 2, 480, 1080),
  (pg_temp.id('day', 3), pg_temp.id('tournament', 3), '2026-12-12', 1, 480, 1080),
  (pg_temp.id('day', 4), pg_temp.id('tournament', 4), '2026-12-12', 1, 480, 1080);
insert into public.courts (id, tournament_id, court_no) values
  (pg_temp.id('court', 1), pg_temp.id('tournament', 1), 1),
  (pg_temp.id('court', 2), pg_temp.id('tournament', 1), 2),
  (pg_temp.id('court', 3), pg_temp.id('tournament', 1), 3),
  (pg_temp.id('court', 4), pg_temp.id('tournament', 3), 1),
  (pg_temp.id('court', 5), pg_temp.id('tournament', 4), 1);
insert into public.divisions (id, tournament_id, name, division_order, team_cap, play_format,
                              play_format_custom, target_distance_min, target_distance_max) values
  (pg_temp.id('division', 1), pg_temp.id('tournament', 1), '公開組', 1, 32, 'custom', '混合 3 對 3', 6, 10),
  (pg_temp.id('division', 2), pg_temp.id('tournament', 1), '全齡組', 2, null, null, null, null, null),
  (pg_temp.id('division', 3), pg_temp.id('tournament', 1), 'U13', 3, null, 'doubles', null, null, null),
  (pg_temp.id('division', 4), pg_temp.id('tournament', 1), '長青組', 4, null, null, null, null, null),
  (pg_temp.id('division', 31), pg_temp.id('tournament', 3), 'B1', 1, null, null, null, null, null),
  (pg_temp.id('division', 41), pg_temp.id('tournament', 4), 'X1', 1, null, null, null, null, null),
  (pg_temp.id('division', 51), pg_temp.id('tournament', 5), 'P1', 1, null, null, null, null, null);
insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no) values
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('day', 1), null, null, 1),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('day', 2), 480, 600, 1),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('day', 2), 660, 780, 2),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('day', 2), 840, 960, 3),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('day', 2), 990, 1080, 4),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 3), pg_temp.id('day', 1), 540, null, 1),
  (pg_temp.id('tournament', 3), pg_temp.id('division', 31), pg_temp.id('day', 3), null, null, 1),
  (pg_temp.id('tournament', 4), pg_temp.id('division', 41), pg_temp.id('day', 4), null, null, 1);
insert into public.division_courts (tournament_id, division_id, court_id, court_no) values
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('court', 1), 1),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('court', 2), 2),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 3), pg_temp.id('court', 3), 3),
  (pg_temp.id('tournament', 3), pg_temp.id('division', 31), pg_temp.id('court', 4), 1),
  (pg_temp.id('tournament', 4), pg_temp.id('division', 41), pg_temp.id('court', 5), 1);
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  (pg_temp.id('team', 1), pg_temp.id('tournament', 1), pg_temp.id('division', 1), '甲隊', 1),
  (pg_temp.id('team', 2), pg_temp.id('tournament', 1), pg_temp.id('division', 1), '乙隊', 2);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  (pg_temp.id('stage', 1), pg_temp.id('tournament', 1), pg_temp.id('division', 1), 1, 'Final', 'single_elim',
   '{"format":"single_elim","placementScope":2,"pointsToWin":13,"advanceCount":null,"time":{"mode":"timed","minutes":45,"bufferMinutes":5}}');
insert into public.stage_entries (tournament_id, division_id, stage_id, team_id, seed_in_stage) values
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('stage', 1), pg_temp.id('team', 1), 1),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('stage', 1), pg_temp.id('team', 2), 2);
insert into public.matches (tournament_id, division_id, stage_id, match_key, round_no,
                            team_a_id, team_b_id, court_no, scheduled_at, match_no) values
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('stage', 1), 'se:r1:m1', 1,
   pg_temp.id('team', 1), pg_temp.id('team', 2), 1, '2026-12-12 09:00+08', 1),
  (pg_temp.id('tournament', 1), pg_temp.id('division', 1), pg_temp.id('stage', 1), 'se:r1:m2', 1,
   null, null, 2, '2026-12-12 09:00+08', 2);
insert into public.division_award_settings (division_id, tournament_id, award_places) values
  (pg_temp.id('division', 1), pg_temp.id('tournament', 1), 3);
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id = pg_temp.id('tournament', 5);

select lives_ok('set constraints all immediate', 'FIXTURE: deferred window checks pass for the fixture');
-- Back to deferred, so the copy's window rows are only checked by the explicit
-- `set constraints all immediate` assertions below.
set constraints all deferred;

insert into saved values
  ('matches_ta', pg_temp.matches_of(pg_temp.id('tournament', 1))),
  ('a1_resources', pg_temp.resources_of(pg_temp.id('division', 1))),
  ('a1_row', (select pg_catalog.to_jsonb(d) from public.divisions as d where d.id = pg_temp.id('division', 1)));

-- 1. Function settings --------------------------------------------------------
select is(
  (select procedure.prosecdef::text || '|' || (procedure.proconfig = array['search_path=""'])::text || '|'
     || pg_catalog.pg_get_userbyid(procedure.proowner) || '|' || procedure.provolatile::text || '|'
     || pg_catalog.pg_get_function_result(procedure.oid)
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'public.copy_division_v1(uuid, uuid, bigint)'::regprocedure),
  'true|true|postgres|v|jsonb',
  'SETTINGS: SECURITY DEFINER, proconfig is exactly the empty search_path, owner postgres, volatile, returns jsonb');
select is(
  (select proacl::text from pg_catalog.pg_proc
   where oid = 'public.copy_division_v1(uuid, uuid, bigint)'::regprocedure),
  '{postgres=X/postgres,authenticated=X/postgres}',
  'SETTINGS: ACL is EXECUTE for authenticated only (no PUBLIC entry, no anon, no service_role)');
select ok(has_function_privilege('authenticated', 'public.copy_division_v1(uuid, uuid, bigint)', 'EXECUTE'),
  'SETTINGS: authenticated may execute');
select ok(not has_function_privilege('anon', 'public.copy_division_v1(uuid, uuid, bigint)', 'EXECUTE'),
  'SETTINGS: anon may not execute');
select ok(not has_function_privilege('service_role', 'public.copy_division_v1(uuid, uuid, bigint)', 'EXECUTE'),
  'SETTINGS: service_role may not execute');
select ok(not has_function_privilege('public', 'public.copy_division_v1(uuid, uuid, bigint)', 'EXECUTE'),
  'SETTINGS: PUBLIC may not execute');
select is((select pg_catalog.count(*)::integer from pg_catalog.pg_proc where proname = 'copy_division_v1'), 1,
  'SETTINGS: exactly one overload');
select is(
  (select pg_catalog.pg_get_function_identity_arguments('public.copy_division_v1(uuid, uuid, bigint)'::regprocedure)),
  'p_tournament_id uuid, p_source_division_id uuid, p_expected_revision bigint',
  'SETTINGS: argument names and types match the contract');
select ok(
  (select pg_catalog.pg_get_functiondef('public.copy_division_v1(uuid, uuid, bigint)'::regprocedure)
     !~* '\mexecute\M'),
  'SETTINGS: no dynamic SQL (no EXECUTE statement) in the body');
set local role anon;
select throws_ok(
  format('select public.copy_division_v1(%L, %L, 0)', pg_temp.id('tournament', 1), pg_temp.id('division', 1)),
  '42501', null, 'SETTINGS: an anon call is refused by the ACL');
reset role;

-- 2. Parameters, one expected code each, in check order -----------------------
insert into saved values ('world_0', pg_temp.world()), ('rev_a_0', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))));

select pg_temp.begin_no_uid();
set local role authenticated;
insert into results values ('no_uid', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 1),
  pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select is((select value from results where name = 'no_uid'), '{"ok":false,"code":"not_owner"}'::jsonb,
  'PARAMS: auth.uid() is null -> not_owner');

select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values
  ('null_tournament', public.copy_division_v1(null, pg_temp.id('division', 1), pg_temp.rev(pg_temp.id('tournament', 1)))),
  ('null_revision', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 1), null)),
  ('null_source', public.copy_division_v1(pg_temp.id('tournament', 1), null, pg_temp.rev(pg_temp.id('tournament', 1)))),
  ('missing_source', public.copy_division_v1(pg_temp.id('tournament', 1), 'c0d62000-0000-4000-8000-999999999999',
     pg_temp.rev(pg_temp.id('tournament', 1)))),
  ('null_all', public.copy_division_v1(null, null, null));
reset role;
select is((select value from results where name = 'null_tournament'), '{"ok":false,"code":"not_owner"}'::jsonb,
  'PARAMS: p_tournament_id null -> not_owner');
select is((select value from results where name = 'null_revision'), '{"ok":false,"code":"stale_revision"}'::jsonb,
  'PARAMS: p_expected_revision null -> stale_revision');
select is((select value from results where name = 'null_source'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'PARAMS: p_source_division_id null -> invalid_payload');
select is((select value from results where name = 'missing_source'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'PARAMS: a source division that does not exist -> invalid_payload');
select is((select value from results where name = 'null_all'), '{"ok":false,"code":"not_owner"}'::jsonb,
  'PARAMS: all null -> not_owner (the first check wins)');
select is(pg_temp.world(), (select value from saved where name = 'world_0'),
  'PARAMS: no refused call wrote any division, day or court row');
select is(pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))), (select value from saved where name = 'rev_a_0'),
  'PARAMS: no refused call moved TA schedule_revision');

-- 3. Cross-tenant --------------------------------------------------------------
insert into saved values
  ('rev_x_0', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 4)))),
  ('rev_b_0', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 3))));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values
  ('others_tournament_own_division', public.copy_division_v1(pg_temp.id('tournament', 4), pg_temp.id('division', 1),
     pg_temp.rev(pg_temp.id('tournament', 4)))),
  ('own_tournament_others_division', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 41),
     pg_temp.rev(pg_temp.id('tournament', 1)))),
  ('own_tournament_other_own_division', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 31),
     pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select pg_temp.begin_request(pg_temp.id('user', 2));
set local role authenticated;
insert into results values
  ('other_user_on_ta', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 1),
     pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select is((select value from results where name = 'others_tournament_own_division'), '{"ok":false,"code":"not_owner"}'::jsonb,
  'TENANT: another owner''s tournament + my division -> not_owner');
select is((select value from results where name = 'own_tournament_others_division'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'TENANT: my tournament + another owner''s division -> invalid_payload');
select is((select value from results where name = 'own_tournament_other_own_division'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'TENANT: my tournament + a division of my other tournament -> invalid_payload');
select is((select value from results where name = 'other_user_on_ta'), '{"ok":false,"code":"not_owner"}'::jsonb,
  'TENANT: another user on my tournament and division -> not_owner');
select is(pg_temp.world(), (select value from saved where name = 'world_0'),
  'TENANT: no row added or changed on either side (TA, TB, TX divisions, days, courts)');
select ok(
  pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))) = (select value from saved where name = 'rev_a_0')
  and pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 3))) = (select value from saved where name = 'rev_b_0')
  and pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 4))) = (select value from saved where name = 'rev_x_0'),
  'TENANT: no revision moved on TA, TB or TX');

-- 4. Published -------------------------------------------------------------------
insert into saved values ('rev_p_0', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 5))));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
select throws_ok(
  format('select public.copy_division_v1(%L, %L, %s)', pg_temp.id('tournament', 5), pg_temp.id('division', 51),
         pg_temp.rev(pg_temp.id('tournament', 5))),
  '55000', 'tournament_published', 'PUBLISHED: copying in a published tournament raises 55000 tournament_published');
select throws_ok(
  format('select public.copy_division_v1(%L, %L, null)', pg_temp.id('tournament', 5), pg_temp.id('division', 51)),
  '55000', 'tournament_published', 'PUBLISHED: the publish lock is checked before the revision');
reset role;
select is((select pg_catalog.count(*)::integer from public.divisions where tournament_id = pg_temp.id('tournament', 5)), 1,
  'PUBLISHED: no division added');
select is(pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 5))), (select value from saved where name = 'rev_p_0'),
  'PUBLISHED: revision unchanged');

-- 5. Successful copy of A1, revision and resources ------------------------------
insert into saved values ('rev_a_1', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('copy_a1', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 1),
  pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;

select is(
  (select pg_catalog.array_agg(key order by key) from pg_catalog.jsonb_object_keys(
     (select value from results where name = 'copy_a1')) as key),
  array['division_id', 'division_order', 'name', 'ok', 'revision'],
  'RETURN: exactly the five keys ok, revision, division_id, division_order, name');
select is((select value -> 'ok' from results where name = 'copy_a1'), 'true'::jsonb, 'COPY: ok');
select is((select value ->> 'name' from results where name = 'copy_a1'), '公開組 複本', 'NAME: ordinary source gets " 複本"');
select is((select (value ->> 'division_order')::integer from results where name = 'copy_a1'), 5,
  'ORDER: the copy goes last (max 4 + 1)');
select is(pg_temp.rev(pg_temp.id('tournament', 1)),
  (select value from saved where name = 'rev_a_1')::text::bigint + 1, 'REVISION: exactly +1');
select is((select (value ->> 'revision')::bigint from results where name = 'copy_a1'), pg_temp.rev(pg_temp.id('tournament', 1)),
  'REVISION: the returned revision equals the stored one');
select ok(exists (
  select 1 from public.divisions as d, results as r
  where r.name = 'copy_a1' and d.id = (r.value ->> 'division_id')::uuid
    and d.tournament_id = pg_temp.id('tournament', 1) and d.name = r.value ->> 'name'
    and d.division_order = (r.value ->> 'division_order')::integer),
  'COPY: division_id names the new row in TA with the returned name and order');

insert into saved select 'a1_copy_id', value -> 'division_id' from results where name = 'copy_a1';
create function pg_temp.saved_id(p_name text)
returns uuid language sql stable set search_path = '' as $$
  select (value #>> '{}')::uuid from pg_temp.saved where name = p_name
$$;

select is(
  pg_temp.resources_of(pg_temp.saved_id('a1_copy_id')),
  (select value from saved where name = 'a1_resources'),
  'RESOURCES: days (window_no 1-4, null override on day 1), courts and the five details copied verbatim');
select is(
  (select pg_catalog.array_agg(a.window_no order by a.window_no) from public.division_days as a
   where a.division_id = pg_temp.saved_id('a1_copy_id') and a.event_day_id = pg_temp.id('day', 2)),
  array[1, 2, 3, 4]::smallint[], 'RESOURCES: one day with windows 2-4 keeps every window_no');
select ok(
  (select a.start_minute is null and a.end_minute is null from public.division_days as a
   where a.division_id = pg_temp.saved_id('a1_copy_id') and a.event_day_id = pg_temp.id('day', 1)),
  'RESOURCES: a window with null overrides stays null');
select lives_ok('set constraints all immediate', 'RESOURCES: the deferred window check accepts the copy');

select is(pg_temp.resources_of(pg_temp.id('division', 1)), (select value from saved where name = 'a1_resources'),
  'UNCHANGED: source days, courts and details');
select is((select pg_catalog.to_jsonb(d) from public.divisions as d where d.id = pg_temp.id('division', 1)),
  (select value from saved where name = 'a1_row'), 'UNCHANGED: the source divisions row');
select is(pg_temp.matches_of(pg_temp.id('tournament', 1)), (select value from saved where name = 'matches_ta'),
  'UNCHANGED: every TA match row, match_no included');
select ok(
  not exists (select 1 from public.teams where division_id = pg_temp.saved_id('a1_copy_id'))
  and not exists (select 1 from public.stages where division_id = pg_temp.saved_id('a1_copy_id'))
  and not exists (select 1 from public.stage_entries where division_id = pg_temp.saved_id('a1_copy_id'))
  and not exists (select 1 from public.stage_draws where division_id = pg_temp.saved_id('a1_copy_id'))
  and not exists (select 1 from public.matches where division_id = pg_temp.saved_id('a1_copy_id'))
  and not exists (select 1 from public.division_award_settings where division_id = pg_temp.saved_id('a1_copy_id')),
  'UNCHANGED: the copy has no teams, stages, stage_entries, stage_draws, matches or award settings');
select is((select pg_catalog.count(*)::integer from public.teams where division_id = pg_temp.id('division', 1)), 2,
  'UNCHANGED: the source keeps its teams');

-- Stale revision now (the copy moved it).
insert into saved values ('world_1', pg_temp.world()), ('rev_a_2', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('stale', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 1),
  (select value from saved where name = 'rev_a_1')::text::bigint));
reset role;
select is((select value from results where name = 'stale'), '{"ok":false,"code":"stale_revision"}'::jsonb,
  'REVISION: the pre-copy revision is now stale');
select is(pg_temp.world(), (select value from saved where name = 'world_1'), 'REVISION: a stale call writes nothing');
select is(pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))), (select value from saved where name = 'rev_a_2'),
  'REVISION: a stale call leaves the revision unchanged');

-- 6. Source with no day and no court (A2) ---------------------------------------
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('copy_a2', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 2),
  pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select is((select value ->> 'name' from results where name = 'copy_a2'), '全齡組 複本', 'RESOURCES: A2 copied');
select is(pg_temp.resources_of(((select value ->> 'division_id' from results where name = 'copy_a2'))::uuid),
  '{"days":[],"courts":[],"details":[null,null,null,null,null]}'::jsonb,
  'RESOURCES: a source without days or courts gives a copy without days or courts');

-- 7. Order ------------------------------------------------------------------------
-- Gap: delete U13 (order 3). Max is now 6 (A2 copy). The copy goes to 7.
delete from public.divisions where id = pg_temp.id('division', 3);
insert into saved values ('orders_before_gap', pg_temp.orders_except(pg_temp.id('tournament', 1), array[]::uuid[]));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('copy_after_gap', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 4),
  pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select is((select (value ->> 'division_order')::integer from results where name = 'copy_after_gap'), 7,
  'ORDER: after a gap the copy is max + 1, the gap stays');
select is(
  pg_temp.orders_except(pg_temp.id('tournament', 1),
    array[((select value ->> 'division_id' from results where name = 'copy_after_gap'))::uuid]),
  (select value from saved where name = 'orders_before_gap'),
  'ORDER: every other division keeps its order');

-- Source is the last division.
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('copy_last', public.copy_division_v1(pg_temp.id('tournament', 1),
  ((select value ->> 'division_id' from results where name = 'copy_after_gap'))::uuid, pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select is((select (value ->> 'division_order')::integer from results where name = 'copy_last'), 8,
  'ORDER: copying the last division gives max + 1');
select is((select value ->> 'name' from results where name = 'copy_last'), '長青組 複本 複本',
  'NAME: a copy of a copy appends another suffix');

-- Near the upper bound.
update public.divisions set division_order = 2147483646 where id = pg_temp.id('division', 4);
insert into saved values ('orders_before_cap', pg_temp.orders_except(pg_temp.id('tournament', 1), array[]::uuid[]));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('copy_cap_minus_1', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 2),
  pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select is((select (value ->> 'division_order')::integer from results where name = 'copy_cap_minus_1'), 2147483647,
  'ORDER: max 2147483646 -> the copy takes 2147483647');
select is((select value ->> 'name' from results where name = 'copy_cap_minus_1'), '全齡組 複本 2',
  'NAME: " 複本" taken -> " 複本 2"');
insert into saved values ('world_cap', pg_temp.world()), ('rev_cap', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('copy_at_cap', public.copy_division_v1(pg_temp.id('tournament', 1), pg_temp.id('division', 2),
  pg_temp.rev(pg_temp.id('tournament', 1))));
reset role;
select is((select value from results where name = 'copy_at_cap'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'ORDER: max 2147483647 has no successor -> invalid_payload');
select is(pg_temp.world(), (select value from saved where name = 'world_cap'), 'ORDER: the refused call wrote nothing');
select is(pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 1))), (select value from saved where name = 'rev_cap'),
  'ORDER: the refused call left the revision unchanged');
select is(
  pg_temp.orders_except(pg_temp.id('tournament', 1),
    array[((select value ->> 'division_id' from results where name = 'copy_cap_minus_1'))::uuid]),
  (select value from saved where name = 'orders_before_cap'),
  'ORDER: near the bound every other division keeps its order');
select is(pg_temp.matches_of(pg_temp.id('tournament', 1)), (select value from saved where name = 'matches_ta'),
  'UNCHANGED: TA matches still identical after every copy');

-- 8. Names (TN) -------------------------------------------------------------------
insert into public.divisions (id, tournament_id, name, division_order) values
  (pg_temp.id('division', 21), pg_temp.id('tournament', 2), pg_catalog.repeat('組', 80), 1),
  (pg_temp.id('division', 22), pg_temp.id('tournament', 2), '男子組', 2),
  (pg_temp.id('division', 23), pg_temp.id('tournament', 2), '男子組 複本', 3),
  (pg_temp.id('division', 24), pg_temp.id('tournament', 2), '男子組 複本 2', 4),
  (pg_temp.id('division', 25), pg_temp.id('tournament', 2), pg_catalog.repeat('🎯', 79), 5),
  (pg_temp.id('division', 26), pg_temp.id('tournament', 2), 'Z', 6),
  (pg_temp.id('division', 27), pg_temp.id('tournament', 2), '未命名組別', 7),
  (pg_temp.id('division', 28), pg_temp.id('tournament', 2), '未命名組別 2', 8);
insert into public.divisions (tournament_id, name, division_order)
select pg_temp.id('tournament', 2), 'Z' || case when n = 1 then ' 複本' else ' 複本 ' || n::text end, 100 + n
from pg_catalog.generate_series(1, 99) as n;

select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('name_80', public.copy_division_v1(pg_temp.id('tournament', 2), pg_temp.id('division', 21),
  pg_temp.rev(pg_temp.id('tournament', 2))));
select pg_temp.begin_request(pg_temp.id('user', 1));
insert into results values ('name_third', public.copy_division_v1(pg_temp.id('tournament', 2), pg_temp.id('division', 22),
  pg_temp.rev(pg_temp.id('tournament', 2))));
select pg_temp.begin_request(pg_temp.id('user', 1));
insert into results values ('name_emoji', public.copy_division_v1(pg_temp.id('tournament', 2), pg_temp.id('division', 25),
  pg_temp.rev(pg_temp.id('tournament', 2))));
select pg_temp.begin_request(pg_temp.id('user', 1));
insert into results values ('name_placeholder', public.copy_division_v1(pg_temp.id('tournament', 2), pg_temp.id('division', 27),
  pg_temp.rev(pg_temp.id('tournament', 2))));
select pg_temp.begin_request(pg_temp.id('user', 1));
insert into results values ('name_placeholder_n', public.copy_division_v1(pg_temp.id('tournament', 2), pg_temp.id('division', 28),
  pg_temp.rev(pg_temp.id('tournament', 2))));
reset role;

select is((select value ->> 'name' from results where name = 'name_80'), pg_catalog.repeat('組', 77) || ' 複本',
  'NAME: an 80-character source is cut to 77 characters before " 複本"');
select is((select pg_catalog.length(value ->> 'name') from results where name = 'name_80'), 80,
  'NAME: the truncated copy is exactly 80 characters');
select is((select value ->> 'name' from results where name = 'name_third'), '男子組 複本 3',
  'NAME: " 複本" and " 複本 2" taken -> " 複本 3"');
select is((select value ->> 'name' from results where name = 'name_emoji'), pg_catalog.repeat('🎯', 77) || ' 複本',
  'NAME: multi-byte (4-byte) characters are counted as characters, not bytes');
select ok((select pg_catalog.length(value ->> 'name') = 80 and pg_catalog.octet_length(value ->> 'name') > 80
           from results where name = 'name_emoji'),
  'NAME: the emoji copy is 80 characters and more than 80 bytes');
select is((select value ->> 'name' from results where name = 'name_placeholder'), '未命名組別 3',
  'NAME: a 未命名組別 source gets the next free 未命名組別 N, not a 複本 suffix');
select is((select value ->> 'name' from results where name = 'name_placeholder_n'), '未命名組別 4',
  'NAME: a 未命名組別 N source also gets the next free 未命名組別 N');

insert into saved values ('world_names', pg_temp.world()), ('rev_n', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 2))));
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('name_exhausted', public.copy_division_v1(pg_temp.id('tournament', 2), pg_temp.id('division', 26),
  pg_temp.rev(pg_temp.id('tournament', 2))));
reset role;
select is((select value from results where name = 'name_exhausted'), '{"ok":false,"code":"name_exhausted"}'::jsonb,
  'NAME: " 複本" .. " 複本 99" all taken -> name_exhausted');
select is(pg_temp.world(), (select value from saved where name = 'world_names'), 'NAME: name_exhausted writes nothing');
select is(pg_catalog.to_jsonb(pg_temp.rev(pg_temp.id('tournament', 2))), (select value from saved where name = 'rev_n'),
  'NAME: name_exhausted leaves the revision unchanged');

insert into public.divisions (tournament_id, name, division_order)
select pg_temp.id('tournament', 2), '未命名組別 ' || n::text, 300 + n
from pg_catalog.generate_series(5, 99) as n;
select pg_temp.begin_request(pg_temp.id('user', 1));
set local role authenticated;
insert into results values ('placeholder_exhausted', public.copy_division_v1(pg_temp.id('tournament', 2), pg_temp.id('division', 27),
  pg_temp.rev(pg_temp.id('tournament', 2))));
reset role;
select is((select value from results where name = 'placeholder_exhausted'), '{"ok":false,"code":"name_exhausted"}'::jsonb,
  'NAME: 未命名組別 2 .. 99 all taken -> name_exhausted');

select lives_ok('set constraints all immediate', 'FINAL: every deferred check passes after all copies');

select * from finish();
rollback;
