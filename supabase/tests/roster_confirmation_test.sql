begin;
select no_plan();
-- Organizer v2 S07 (TEAM1/TEAM2): public.division_roster_confirmations,
-- public.set_division_roster_confirmation_v1 and the teams trigger
-- (20261128090000_roster_confirmation.sql). Contract:
-- docs/organizer-setup-impl-plan.md §5f pgTAP list and SR1-SR11.
-- The backfill and the down script are covered by
-- roster_confirmation_rollback_test.sql.
--
-- Run ONLY through the rollback runner against a throwaway database
-- (plan §2 migration rule 0/4), never the shared local stack:
--   printf 'create extension if not exists pgtap with schema extensions;\n' > "$TMPDIR/pgtap-prelude.sql"
--   <runner> "$TMPDIR/pgtap-prelude.sql" supabase/tests/roster_confirmation_test.sql
--
-- Fixture (as postgres): owner O (user 1), other user X (user 2).
--   TA (O, draft)      A1 '公開組' (teams 1, 2), A2 '全齡組' (no team),
--                      A3 'U13' (team 3).
--   TB (O, draft)      B1 (team 11); O's other tournament.
--   TX (X, draft)      X1 (team 21).
--   TP (O, published)  P1 (team 31), public slug s07-roster-tp.
--   TD (O, draft)      D1 (team 41), D2 (team 42); division deletes.
--   TE (O, draft)      E1 (team 51); tournament delete.
--   TC (O, published)  C1 (team 61); cancel_tournament.

-- == Helpers ======================================================================
create function pg_temp.id(p_kind text, n integer)
returns uuid language sql immutable set search_path = '' as $$
  select (case p_kind
    when 'user' then 'c0d70000'
    when 'tournament' then 'c0d71000'
    when 'division' then 'c0d72000'
    when 'team' then 'c0d73000'
  end || '-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.t(n integer) returns uuid language sql immutable as $$ select pg_temp.id('tournament', n) $$;
create function pg_temp.d(n integer) returns uuid language sql immutable as $$ select pg_temp.id('division', n) $$;

-- p_user 0 = signed out (no auth.uid()).
create function pg_temp.request(p_user integer)
returns void language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
  perform pg_catalog.set_config('request.jwt.claim.sub',
    case when p_user = 0 then '' else pg_temp.id('user', p_user)::text end, true);
  perform pg_catalog.set_config('request.jwt.claims',
    case when p_user = 0 then '{"role":"authenticated"}'
    else pg_catalog.jsonb_build_object('sub', pg_temp.id('user', p_user)::text, 'role', 'authenticated')::text end,
    true);
end;
$$;

-- One RPC call as `authenticated` for user p_user.
create function pg_temp.setc(p_user integer, p_tournament uuid, p_division uuid, p_confirmed boolean)
returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.request(p_user);
  set local role authenticated;
  select public.set_division_roster_confirmation_v1(p_tournament, p_division, p_confirmed) into r;
  reset role;
  return r;
end;
$$;

-- One statement as `authenticated` for user p_user (a PostgREST request).
create function pg_temp.as_user(p_user integer, p_sql text)
returns void language plpgsql as $$
begin
  perform pg_temp.request(p_user);
  set local role authenticated;
  execute p_sql;
  reset role;
end;
$$;

create function pg_temp.rev(p_tournament uuid)
returns bigint language sql stable set search_path = '' as $$
  select tournament.schedule_revision from public.tournaments as tournament where tournament.id = p_tournament
$$;

create function pg_temp.confirmed(p_division uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.division_roster_confirmations as c where c.division_id = p_division)
$$;

create function pg_temp.row_of(p_division uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.to_jsonb(c) from public.division_roster_confirmations as c where c.division_id = p_division
$$;

-- Every fixture row a confirmation call must leave alone.
create function pg_temp.world()
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'tournaments', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x) order by x.id), '[]')
                    from public.tournaments as x where x.id::text like 'c0d71000-%'),
    'divisions', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x) order by x.id), '[]')
                  from public.divisions as x where x.tournament_id::text like 'c0d71000-%'),
    'teams', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x) order by x.id), '[]')
              from public.teams as x where x.tournament_id::text like 'c0d71000-%'),
    'stages', (select pg_catalog.count(*) from public.stages as x where x.tournament_id::text like 'c0d71000-%'),
    'matches', (select pg_catalog.count(*) from public.matches as x where x.tournament_id::text like 'c0d71000-%')
  )
$$;

create function pg_temp.confirmations()
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) order by c.division_id), '[]')
  from public.division_roster_confirmations as c where c.tournament_id::text like 'c0d71000-%'
$$;

create function pg_temp.acl_of_proc(p_proc regprocedure)
returns text language sql stable as $$
  select pg_catalog.string_agg(
    case when a.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type,
    ',' order by 1)
  from pg_catalog.pg_proc as p cross join lateral pg_catalog.aclexplode(p.proacl) as a
  where p.oid = p_proc and a.grantee <> p.proowner
$$;

create temporary table results (name text primary key, value jsonb);
grant select, insert on results to authenticated;
create temporary table saved (name text primary key, value jsonb);
grant select on saved to authenticated;

-- == 0. Fixture ===================================================================
insert into auth.users (id, email) values
  (pg_temp.id('user', 1), 's07-roster-owner@example.test'),
  (pg_temp.id('user', 2), 's07-roster-other@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  (pg_temp.t(1), pg_temp.id('user', 1), 'S07 TA', 's07-roster-ta'),
  (pg_temp.t(2), pg_temp.id('user', 1), 'S07 TB', 's07-roster-tb'),
  (pg_temp.t(3), pg_temp.id('user', 2), 'S07 TX', 's07-roster-tx'),
  (pg_temp.t(4), pg_temp.id('user', 1), 'S07 TP', 's07-roster-tp'),
  (pg_temp.t(5), pg_temp.id('user', 1), 'S07 TD', 's07-roster-td'),
  (pg_temp.t(6), pg_temp.id('user', 1), 'S07 TE', 's07-roster-te'),
  (pg_temp.t(7), pg_temp.id('user', 1), 'S07 TC', 's07-roster-tc');
insert into public.divisions (id, tournament_id, name, division_order) values
  (pg_temp.d(1), pg_temp.t(1), '公開組', 1),
  (pg_temp.d(2), pg_temp.t(1), '全齡組', 2),
  (pg_temp.d(3), pg_temp.t(1), 'U13', 3),
  (pg_temp.d(11), pg_temp.t(2), 'B1', 1),
  (pg_temp.d(21), pg_temp.t(3), 'X1', 1),
  (pg_temp.d(31), pg_temp.t(4), 'P1', 1),
  (pg_temp.d(41), pg_temp.t(5), 'D1', 1),
  (pg_temp.d(42), pg_temp.t(5), 'D2', 2),
  (pg_temp.d(51), pg_temp.t(6), 'E1', 1),
  (pg_temp.d(61), pg_temp.t(7), 'C1', 1);
insert into public.teams (id, tournament_id, division_id, name, team_no) values
  (pg_temp.id('team', 1), pg_temp.t(1), pg_temp.d(1), '甲隊', 1),
  (pg_temp.id('team', 2), pg_temp.t(1), pg_temp.d(1), '乙隊', 2),
  (pg_temp.id('team', 3), pg_temp.t(1), pg_temp.d(3), '丙隊', 1),
  (pg_temp.id('team', 11), pg_temp.t(2), pg_temp.d(11), 'B 隊', 1),
  (pg_temp.id('team', 21), pg_temp.t(3), pg_temp.d(21), 'X 隊', 1),
  (pg_temp.id('team', 31), pg_temp.t(4), pg_temp.d(31), 'P 隊', 1),
  (pg_temp.id('team', 41), pg_temp.t(5), pg_temp.d(41), 'D1 隊', 1),
  (pg_temp.id('team', 42), pg_temp.t(5), pg_temp.d(42), 'D2 隊', 1),
  (pg_temp.id('team', 51), pg_temp.t(6), pg_temp.d(51), 'E 隊', 1),
  (pg_temp.id('team', 61), pg_temp.t(7), pg_temp.d(61), 'C 隊', 1);
-- Publish last: the publish guard refuses team inserts afterwards.
update public.tournaments set is_public = true, published_at = pg_catalog.now()
where id in (pg_temp.t(4), pg_temp.t(7));

select is(pg_temp.confirmations(), '[]'::jsonb, 'FIXTURE: no confirmation row for the fixture tournaments');

-- == 1. Catalog: table ============================================================
select is(
  (select pg_catalog.array_agg(attname || ':' || pg_catalog.format_type(atttypid, atttypmod) || ':' || attnotnull order by attnum)
   from pg_catalog.pg_attribute
   where attrelid = 'public.division_roster_confirmations'::regclass and attnum > 0 and not attisdropped),
  array['division_id:uuid:true', 'tournament_id:uuid:true', 'confirmed_by:uuid:false',
        'confirmed_at:timestamp with time zone:true', 'legacy:boolean:true'],
  'TABLE: columns, types and nullability');
select is(
  (select pg_catalog.pg_get_expr(adbin, adrelid) from pg_catalog.pg_attrdef
   where adrelid = 'public.division_roster_confirmations'::regclass
     and adnum = (select attnum from pg_catalog.pg_attribute
                  where attrelid = 'public.division_roster_confirmations'::regclass and attname = 'legacy')),
  'false', 'TABLE: legacy defaults to false');
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_attrdef
   where adrelid = 'public.division_roster_confirmations'::regclass),
  1, 'TABLE: legacy is the only column with a default');
select is(
  (select pg_catalog.pg_get_constraintdef(oid) from pg_catalog.pg_constraint
   where conrelid = 'public.division_roster_confirmations'::regclass and contype = 'p'),
  'PRIMARY KEY (division_id)', 'TABLE: primary key (division_id)');
select is(
  (select pg_catalog.array_agg(pg_catalog.pg_get_constraintdef(oid)) from pg_catalog.pg_constraint
   where conrelid = 'public.division_roster_confirmations'::regclass and contype = 'f'),
  array['FOREIGN KEY (division_id, tournament_id) REFERENCES divisions(id, tournament_id) ON DELETE CASCADE'],
  'TABLE: exactly one FK, (division_id, tournament_id) -> divisions (id, tournament_id) on delete cascade');
select is(
  (select pg_catalog.array_agg(conname::text) from pg_catalog.pg_constraint
   where conrelid = 'public.division_roster_confirmations'::regclass and contype = 'c'),
  array['division_roster_confirmations_legacy_check'], 'TABLE: one CHECK constraint, the legacy check');
select is(
  (select pg_catalog.array_agg(pg_catalog.pg_get_indexdef(indexrelid) order by indexrelid)
   from pg_catalog.pg_index
   where indrelid = 'public.division_roster_confirmations'::regclass and not indisprimary),
  array['CREATE INDEX division_roster_confirmations_tournament_idx ON public.division_roster_confirmations USING btree (tournament_id, division_id)'],
  'TABLE: index (tournament_id, division_id)');
select is((select pg_catalog.pg_get_userbyid(relowner)::text from pg_catalog.pg_class
           where oid = 'public.division_roster_confirmations'::regclass),
  'postgres', 'TABLE: owner postgres');
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.division_roster_confirmations'::regclass),
  'TABLE: RLS enabled');
select ok((select not relforcerowsecurity from pg_catalog.pg_class where oid = 'public.division_roster_confirmations'::regclass),
  'TABLE: RLS is not forced (SR2: the definer functions must bypass it)');
select is(
  (select pg_catalog.array_agg(policyname || ':' || cmd || ':' || pg_catalog.array_to_string(roles, '+') || ':' || qual)
   from pg_catalog.pg_policies where schemaname = 'public' and tablename = 'division_roster_confirmations'),
  array['division_roster_confirmations_owner_select:SELECT:authenticated:private.owns_tournament(tournament_id)'],
  'TABLE: one policy, owner select for authenticated; no write policy');
select is(
  (select pg_catalog.string_agg(
     case when a.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(a.grantee)::text end || ':' || a.privilege_type,
     ',' order by 1)
   from pg_catalog.pg_class as c cross join lateral pg_catalog.aclexplode(c.relacl) as a
   where c.oid = 'public.division_roster_confirmations'::regclass and a.grantee <> c.relowner),
  'authenticated:SELECT', 'TABLE: ACL is SELECT for authenticated only (no PUBLIC, anon, service_role)');
select ok(
  not has_table_privilege('anon', 'public.division_roster_confirmations', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_table_privilege('service_role', 'public.division_roster_confirmations', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_table_privilege('authenticated', 'public.division_roster_confirmations', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and has_table_privilege('authenticated', 'public.division_roster_confirmations', 'SELECT'),
  'TABLE: grants checked one by one (anon none, service_role none, authenticated SELECT only)');
select ok(not exists (select 1 from pg_catalog.pg_publication_tables
                      where schemaname = 'public' and tablename = 'division_roster_confirmations'),
  'TABLE: not in any publication (not in supabase_realtime)');

-- == 2. Catalog: RPC ==============================================================
select is(
  pg_catalog.pg_get_function_identity_arguments('public.set_division_roster_confirmation_v1(uuid, uuid, boolean)'::regprocedure),
  'p_tournament_id uuid, p_division_id uuid, p_confirmed boolean', 'RPC: argument names and types');
select is((select pg_catalog.count(*)::integer from pg_catalog.pg_proc where proname = 'set_division_roster_confirmation_v1'),
  1, 'RPC: exactly one overload');
select is(
  (select p.prosecdef::text || '|' || (p.proconfig = array['search_path=""'])::text || '|'
     || pg_catalog.pg_get_userbyid(p.proowner) || '|' || p.provolatile::text || '|'
     || pg_catalog.pg_get_function_result(p.oid)
   from pg_catalog.pg_proc as p
   where p.oid = 'public.set_division_roster_confirmation_v1(uuid, uuid, boolean)'::regprocedure),
  'true|true|postgres|v|jsonb', 'RPC: SECURITY DEFINER, search_path empty, owner postgres, volatile, returns jsonb');
select is(pg_temp.acl_of_proc('public.set_division_roster_confirmation_v1(uuid, uuid, boolean)'),
  'authenticated:EXECUTE', 'RPC: ACL is EXECUTE for authenticated only');
select ok(
  has_function_privilege('authenticated', 'public.set_division_roster_confirmation_v1(uuid, uuid, boolean)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.set_division_roster_confirmation_v1(uuid, uuid, boolean)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.set_division_roster_confirmation_v1(uuid, uuid, boolean)', 'EXECUTE')
  and not has_function_privilege('public', 'public.set_division_roster_confirmation_v1(uuid, uuid, boolean)', 'EXECUTE'),
  'RPC: grants checked one by one (authenticated yes; anon, service_role, PUBLIC no)');
select ok(
  (select pg_catalog.pg_get_functiondef('public.set_division_roster_confirmation_v1(uuid, uuid, boolean)'::regprocedure)
     !~* '\mexecute\M'),
  'RPC: no dynamic SQL');
select ok(
  (select pg_catalog.pg_get_functiondef('public.set_division_roster_confirmation_v1(uuid, uuid, boolean)'::regprocedure)
     !~* 'schedule_revision'),
  'RPC: the body never mentions schedule_revision');

-- == 3. Catalog: trigger function and trigger =====================================
select is(
  (select p.prosecdef::text || '|' || (p.proconfig = array['search_path=""'])::text || '|'
     || pg_catalog.pg_get_userbyid(p.proowner) || '|' || pg_catalog.pg_get_function_result(p.oid)
   from pg_catalog.pg_proc as p
   where p.oid = 'private.clear_division_roster_confirmation()'::regprocedure),
  'true|true|postgres|trigger', 'TRIGGER FN: SECURITY DEFINER, search_path empty, owner postgres, returns trigger');
select is(pg_temp.acl_of_proc('private.clear_division_roster_confirmation()'), null,
  'TRIGGER FN: no EXECUTE grant to anyone but the owner');
select ok(
  not has_function_privilege('authenticated', 'private.clear_division_roster_confirmation()', 'EXECUTE')
  and not has_function_privilege('anon', 'private.clear_division_roster_confirmation()', 'EXECUTE')
  and not has_function_privilege('service_role', 'private.clear_division_roster_confirmation()', 'EXECUTE')
  and not has_function_privilege('public', 'private.clear_division_roster_confirmation()', 'EXECUTE'),
  'TRIGGER FN: authenticated, anon, service_role and PUBLIC may not execute');
select ok(
  (select pg_catalog.pg_get_functiondef('private.clear_division_roster_confirmation()'::regprocedure)
     !~* '\m(execute|raise|owns_tournament|lock_owned_tournament)\M'),
  'TRIGGER FN: no dynamic SQL, no raise, no ownership check (SR2)');
select throws_ok('select private.clear_division_roster_confirmation()', '0A000', null,
  'TRIGGER FN: a direct call as postgres fails (trigger functions can only be called as triggers)');
set local role authenticated;
select throws_ok('select private.clear_division_roster_confirmation()', '42501', null,
  'TRIGGER FN: a direct call as authenticated is refused');
reset role;
set local role anon;
select throws_ok('select private.clear_division_roster_confirmation()', '42501', null,
  'TRIGGER FN: a direct call as anon is refused');
reset role;
select is(
  (select pg_catalog.pg_get_triggerdef(oid) from pg_catalog.pg_trigger
   where tgrelid = 'public.teams'::regclass and tgname = 'teams_clear_roster_confirmation'),
  'CREATE TRIGGER teams_clear_roster_confirmation AFTER INSERT OR DELETE OR UPDATE OF division_id ON public.teams FOR EACH ROW EXECUTE FUNCTION private.clear_division_roster_confirmation()',
  'TRIGGER: AFTER INSERT OR DELETE OR UPDATE OF division_id, FOR EACH ROW, no WHEN clause');
select is(
  (select pg_catalog.count(*)::integer from pg_catalog.pg_trigger
   where tgfoid = 'private.clear_division_roster_confirmation()'::regprocedure),
  1, 'TRIGGER: the function is attached exactly once');
select ok(
  not exists (select 1 from pg_catalog.pg_trigger
              where tgrelid = 'public.teams'::regclass and not tgisinternal
                and tgname <> 'teams_clear_roster_confirmation'
                and tgname not like '%\_notify\_public\_board\_%'
                and (tgtype::integer & 2) = 0),
  'TRIGGER: every other user trigger on teams is a BEFORE trigger');

-- == 4. Parameters: null -> invalid_payload =======================================
insert into saved values ('world_0', pg_temp.world()), ('conf_0', pg_temp.confirmations());
insert into results values
  ('null_tournament', pg_temp.setc(1, null, pg_temp.d(1), true)),
  ('null_division', pg_temp.setc(1, pg_temp.t(1), null, true)),
  ('null_confirmed', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), null)),
  ('null_all_signed_out', pg_temp.setc(0, null, null, null));
select is((select value from results where name = 'null_tournament'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: p_tournament_id null -> invalid_payload');
select is((select value from results where name = 'null_division'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: p_division_id null -> invalid_payload');
select is((select value from results where name = 'null_confirmed'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: p_confirmed null -> invalid_payload');
select is((select value from results where name = 'null_all_signed_out'), '{"ok":false,"code":"invalid_payload"}'::jsonb,
  'NULL: the null check comes first, even signed out');

-- == 5. Refusals: one not_found for all of them ===================================
insert into results values
  ('signed_out', pg_temp.setc(0, pg_temp.t(1), pg_temp.d(1), true)),
  ('signed_out_cancel', pg_temp.setc(0, pg_temp.t(1), pg_temp.d(1), false)),
  ('other_user', pg_temp.setc(2, pg_temp.t(1), pg_temp.d(1), true)),
  ('other_user_cancel', pg_temp.setc(2, pg_temp.t(1), pg_temp.d(1), false)),
  ('others_tournament', pg_temp.setc(1, pg_temp.t(3), pg_temp.d(21), true)),
  ('others_tournament_own_division', pg_temp.setc(1, pg_temp.t(3), pg_temp.d(1), true)),
  ('own_tournament_others_division', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(21), true)),
  ('cross_tournament', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(11), true)),
  ('cross_tournament_cancel', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(11), false)),
  ('missing_division', pg_temp.setc(1, pg_temp.t(1), 'c0d72000-0000-4000-8000-999999999999', true)),
  ('missing_division_cancel', pg_temp.setc(1, pg_temp.t(1), 'c0d72000-0000-4000-8000-999999999999', false)),
  ('missing_tournament', pg_temp.setc(1, 'c0d71000-0000-4000-8000-999999999999', pg_temp.d(1), true));
select is((select pg_catalog.array_agg(distinct value::text) from results
           where name in ('signed_out', 'signed_out_cancel', 'other_user', 'other_user_cancel', 'others_tournament',
                          'others_tournament_own_division', 'own_tournament_others_division', 'cross_tournament',
                          'cross_tournament_cancel', 'missing_division', 'missing_division_cancel', 'missing_tournament')),
  array['{"ok": false, "code": "not_found"}'],
  'REFUSE: signed out, not the owner, another tenant''s tournament or division, a division of another own tournament, a missing division or tournament -> the same not_found (both branches)');
select is((select pg_catalog.count(*)::integer from results
           where name in ('signed_out', 'signed_out_cancel', 'other_user', 'other_user_cancel', 'others_tournament',
                          'others_tournament_own_division', 'own_tournament_others_division', 'cross_tournament',
                          'cross_tournament_cancel', 'missing_division', 'missing_division_cancel', 'missing_tournament')),
  12, 'REFUSE: all twelve refusal cases ran');

set local role anon;
select throws_ok(
  format('select public.set_division_roster_confirmation_v1(%L, %L, true)', pg_temp.t(1), pg_temp.d(1)),
  '42501', null, 'REFUSE: anon cannot execute the RPC');
reset role;
set local role service_role;
select throws_ok(
  format('select public.set_division_roster_confirmation_v1(%L, %L, true)', pg_temp.t(1), pg_temp.d(1)),
  '42501', null, 'REFUSE: service_role cannot execute the RPC');
reset role;
select is(pg_temp.world(), (select value from saved where name = 'world_0'),
  'REFUSE: no refused call changed any tournament (revision included), division or team');
select is(pg_temp.confirmations(), (select value from saved where name = 'conf_0'),
  'REFUSE: no refused call wrote a confirmation');

-- == 6. No teams =================================================================
insert into results values
  ('no_teams', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(2), true)),
  ('no_teams_cancel', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(2), false));
select is((select value from results where name = 'no_teams'), '{"ok":false,"code":"no_teams"}'::jsonb,
  'NO TEAMS: a division with 0 teams cannot be confirmed');
select is((select value from results where name = 'no_teams_cancel'), '{"ok":true,"confirmed":false}'::jsonb,
  'NO TEAMS: cancelling a division without a row succeeds');
select ok(not pg_temp.confirmed(pg_temp.d(2)), 'NO TEAMS: no row for A2');

-- == 7. Confirm and cancel ========================================================
insert into results values ('confirm_a1', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true));
select is((select value from results where name = 'confirm_a1'), '{"ok":true,"confirmed":true}'::jsonb,
  'CONFIRM: owner confirms A1 -> exactly {ok: true, confirmed: true}');
select is(
  (select pg_catalog.array_agg(key order by key)
   from pg_catalog.jsonb_object_keys((select value from results where name = 'confirm_a1')) as key),
  array['confirmed', 'ok'], 'CONFIRM: exactly the two keys ok, confirmed');
select ok(
  (select c.tournament_id = pg_temp.t(1) and c.confirmed_by = pg_temp.id('user', 1) and not c.legacy
          and c.confirmed_at is not null
   from public.division_roster_confirmations as c where c.division_id = pg_temp.d(1)),
  'CONFIRM: the row carries the verified tournament id, confirmed_by = auth.uid(), legacy false');
select is(pg_temp.world(), (select value from saved where name = 'world_0'),
  'CONFIRM: no tournament (schedule_revision included), division or team row changed');
insert into saved values ('a1_row', pg_temp.row_of(pg_temp.d(1)));

insert into results values ('confirm_a1_again', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true));
select is((select value from results where name = 'confirm_a1_again'), '{"ok":true,"confirmed":true}'::jsonb,
  'CONFIRM: confirming again succeeds');
select is(pg_temp.row_of(pg_temp.d(1)), (select value from saved where name = 'a1_row'),
  'CONFIRM: confirming again changes no field (confirmed_at kept)');
select is((select pg_catalog.count(*)::integer from public.division_roster_confirmations where division_id = pg_temp.d(1)),
  1, 'CONFIRM: still one row');

insert into results values ('cancel_a1', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), false));
select is((select value from results where name = 'cancel_a1'), '{"ok":true,"confirmed":false}'::jsonb,
  'CANCEL: owner cancels A1 -> exactly {ok: true, confirmed: false}');
select ok(not pg_temp.confirmed(pg_temp.d(1)), 'CANCEL: the row is gone');
insert into results values ('cancel_a1_again', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), false));
select is((select value from results where name = 'cancel_a1_again'), '{"ok":true,"confirmed":false}'::jsonb,
  'CANCEL: cancelling again succeeds');
select is(pg_temp.world(), (select value from saved where name = 'world_0'),
  'CANCEL: no tournament (schedule_revision included), division or team row changed');

-- == 8. Legacy rows ===============================================================
insert into public.division_roster_confirmations (division_id, tournament_id, confirmed_by, confirmed_at, legacy)
values (pg_temp.d(3), pg_temp.t(1), null, '2026-11-01 00:00+00', true);
insert into saved values ('a3_legacy', pg_temp.row_of(pg_temp.d(3)));
insert into results values ('confirm_legacy', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(3), true));
select is((select value from results where name = 'confirm_legacy'), '{"ok":true,"confirmed":true}'::jsonb,
  'LEGACY: confirming a legacy row succeeds');
select is(pg_temp.row_of(pg_temp.d(3)), (select value from saved where name = 'a3_legacy'),
  'LEGACY: the legacy row is not converted (legacy true, confirmed_by null, confirmed_at kept)');
insert into results values ('cancel_legacy', pg_temp.setc(1, pg_temp.t(1), pg_temp.d(3), false));
select is((select value from results where name = 'cancel_legacy'), '{"ok":true,"confirmed":false}'::jsonb,
  'LEGACY: cancelling a legacy row succeeds');
select ok(not pg_temp.confirmed(pg_temp.d(3)), 'LEGACY: the legacy row is gone after cancel');

-- == 9. Constraints ===============================================================
select throws_ok(
  format($$insert into public.division_roster_confirmations (division_id, tournament_id, confirmed_by, confirmed_at, legacy)
           values (%L, %L, %L, now(), false)$$, pg_temp.d(1), pg_temp.t(2), pg_temp.id('user', 1)),
  '23503', null, 'FK: a tournament_id that is not the division''s tournament is rejected');
select throws_ok(
  format($$insert into public.division_roster_confirmations (division_id, tournament_id, confirmed_by, confirmed_at, legacy)
           values (%L, %L, null, now(), false)$$, pg_temp.d(1), pg_temp.t(1)),
  '23514', null, 'CHECK: a non-legacy row without confirmed_by is rejected');
select throws_ok(
  format($$insert into public.division_roster_confirmations (division_id, tournament_id, confirmed_by, confirmed_at, legacy)
           values (%L, %L, %L, now(), true)$$, pg_temp.d(1), pg_temp.t(1), pg_temp.id('user', 1)),
  '23514', null, 'CHECK: a legacy row with confirmed_by is rejected');
select throws_ok(
  format($$insert into public.division_roster_confirmations (division_id, tournament_id, confirmed_by, confirmed_at)
           values (%L, %L, %L, null)$$, pg_temp.d(1), pg_temp.t(1), pg_temp.id('user', 1)),
  '23502', null, 'NOT NULL: confirmed_at is required');

-- == 10. Reads under RLS ==========================================================
select is(pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true), '{"ok":true,"confirmed":true}'::jsonb,
  'RLS: setup, A1 confirmed by O');
select is(pg_temp.setc(2, pg_temp.t(3), pg_temp.d(21), true), '{"ok":true,"confirmed":true}'::jsonb,
  'RLS: setup, X1 confirmed by X');
select pg_temp.request(1);
set local role authenticated;
insert into results values ('owner_reads', (select pg_catalog.jsonb_agg(c.division_id order by c.division_id)
  from public.division_roster_confirmations as c));
reset role;
select is((select value from results where name = 'owner_reads'), pg_catalog.jsonb_build_array(pg_temp.d(1)),
  'RLS: the owner reads exactly the own rows (A1), not X1');
select pg_temp.request(2);
set local role authenticated;
insert into results values ('other_reads_a1', (select pg_catalog.to_jsonb(pg_catalog.count(*)) from public.division_roster_confirmations as c
  where c.tournament_id = pg_temp.t(1)));
reset role;
select is((select value from results where name = 'other_reads_a1'), '0'::jsonb,
  'RLS: another owner reads 0 rows of TA');
select pg_temp.request(0);
set local role authenticated;
insert into results values ('signed_out_reads', (select pg_catalog.to_jsonb(pg_catalog.count(*)) from public.division_roster_confirmations));
reset role;
select is((select value from results where name = 'signed_out_reads'), '0'::jsonb,
  'RLS: authenticated without a uid reads 0 rows');
set local role anon;
select throws_ok('select * from public.division_roster_confirmations', '42501', null, 'RLS: anon select -> 42501');
reset role;
set local role service_role;
select throws_ok('select * from public.division_roster_confirmations', '42501', null, 'RLS: service_role select -> 42501');
reset role;
select pg_temp.request(1);
set local role authenticated;
select throws_ok(
  format($$insert into public.division_roster_confirmations (division_id, tournament_id, confirmed_by, confirmed_at)
           values (%L, %L, %L, now())$$, pg_temp.d(3), pg_temp.t(1), pg_temp.id('user', 1)),
  '42501', null, 'RLS: the owner cannot insert directly');
select throws_ok('update public.division_roster_confirmations set legacy = legacy', '42501', null,
  'RLS: the owner cannot update directly');
select throws_ok('delete from public.division_roster_confirmations', '42501', null,
  'RLS: the owner cannot delete directly');
reset role;
select ok(pg_temp.confirmed(pg_temp.d(1)) and pg_temp.confirmed(pg_temp.d(21)), 'RLS: both rows still there');

-- == 11. Team writes as authenticated (the trigger) ===============================
-- A1 is confirmed (section 10). Each write is its own request, so each moves
-- schedule_revision by exactly +1 as before this migration.
insert into saved values ('rev_1', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(1))));
select lives_ok(
  format($$select pg_temp.as_user(1, %L)$$,
    format($$update public.teams set name = '甲隊改', org = '新北', seed = 1, leader = '風杏君', member_1 = '李一'
             where id = %L$$, pg_temp.id('team', 1))),
  'TRIGGER: the owner edits name, org, seed and staff of a team');
select ok(pg_temp.confirmed(pg_temp.d(1)), 'TRIGGER: editing name, org, seed and staff keeps the confirmation');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_1')::text::bigint + 1,
  'TRIGGER: the edit moved schedule_revision by +1');

select lives_ok(
  format($$select pg_temp.as_user(1, %L)$$,
    format($$insert into public.teams (tournament_id, division_id, name, team_no) values (%L, %L, '丁隊', 3)$$,
      pg_temp.t(1), pg_temp.d(1))),
  'TRIGGER: the owner adds one team');
select ok(not pg_temp.confirmed(pg_temp.d(1)), 'TRIGGER: adding a team clears the confirmation');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_1')::text::bigint + 2,
  'TRIGGER: the insert moved schedule_revision by +1');

select is(pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true), '{"ok":true,"confirmed":true}'::jsonb,
  'TRIGGER: A1 confirmed again');
select is(pg_temp.setc(1, pg_temp.t(1), pg_temp.d(3), true), '{"ok":true,"confirmed":true}'::jsonb,
  'TRIGGER: A3 confirmed');
select lives_ok(
  format($$select pg_temp.as_user(1, %L)$$,
    format($$delete from public.teams where id = %L and tournament_id = %L and division_id = %L$$,
      (select id from public.teams where division_id = pg_temp.d(1) and name = '丁隊'), pg_temp.t(1), pg_temp.d(1))),
  'TRIGGER: the owner deletes one team');
select ok(not pg_temp.confirmed(pg_temp.d(1)), 'TRIGGER: deleting a team clears the confirmation');
select ok(pg_temp.confirmed(pg_temp.d(3)), 'TRIGGER: another division of the same tournament keeps its confirmation');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_1')::text::bigint + 3,
  'TRIGGER: the delete moved schedule_revision by +1');

select is(pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true), '{"ok":true,"confirmed":true}'::jsonb,
  'TRIGGER: A1 confirmed again before the batch');
select lives_ok(
  format($$select pg_temp.as_user(1, %L)$$,
    format($$insert into public.teams (tournament_id, division_id, name, team_no) values
             (%L, %L, '戊隊', 4), (%L, %L, '己隊', 5), (%L, %L, '庚隊', 6)$$,
      pg_temp.t(1), pg_temp.d(1), pg_temp.t(1), pg_temp.d(1), pg_temp.t(1), pg_temp.d(1))),
  'TRIGGER: the owner appends three teams in one statement (import / paste)');
select ok(not pg_temp.confirmed(pg_temp.d(1)), 'TRIGGER: a batch import clears the confirmation');
select is(pg_temp.rev(pg_temp.t(1)), (select value from saved where name = 'rev_1')::text::bigint + 4,
  'TRIGGER: the batch moved schedule_revision by +1');

-- 23505 keeps its code; the failed statement clears nothing.
select is(pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true), '{"ok":true,"confirmed":true}'::jsonb,
  'TRIGGER: A1 confirmed before a duplicate insert');
select pg_temp.request(1);
set local role authenticated;
select throws_ok(
  format($$insert into public.teams (tournament_id, division_id, name, team_no) values (%L, %L, '乙隊', 99)$$,
    pg_temp.t(1), pg_temp.d(1)),
  '23505', null, 'TRIGGER: a duplicate team name still fails with 23505');
reset role;
select ok(pg_temp.confirmed(pg_temp.d(1)), 'TRIGGER: the refused duplicate insert does not clear the confirmation');

-- Moving a team between divisions (no app path does this; defensive).
select lives_ok(
  format($$update public.teams set division_id = %L, team_no = 2 where id = %L$$, pg_temp.d(3), pg_temp.id('team', 2)),
  'TRIGGER: a team moved from A1 to A3 (privileged SQL)');
select ok(not pg_temp.confirmed(pg_temp.d(1)) and not pg_temp.confirmed(pg_temp.d(3)),
  'TRIGGER: moving a team clears both the old and the new division');
select lives_ok(
  format($$update public.teams set division_id = %L, team_no = 2 where id = %L$$, pg_temp.d(1), pg_temp.id('team', 2)),
  'TRIGGER: the team moved back');

-- == 12. Published tournament =====================================================
insert into saved values ('board_0', public.get_public_board_v1('s07-roster-tp')),
  ('tournament_0', (select pg_catalog.to_jsonb(x) from public.get_public_tournament_v1('s07-roster-tp') as x));
insert into results values ('confirm_published', pg_temp.setc(1, pg_temp.t(4), pg_temp.d(31), true));
select is((select value from results where name = 'confirm_published'), '{"ok":true,"confirmed":true}'::jsonb,
  'PUBLISHED: confirmation is allowed after publication');
insert into saved values ('rev_p', pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(4))));
select pg_temp.request(1);
set local role authenticated;
select throws_ok(
  format($$insert into public.teams (tournament_id, division_id, name, team_no) values (%L, %L, 'P2 隊', 2)$$,
    pg_temp.t(4), pg_temp.d(31)),
  '55000', 'tournament_published', 'PUBLISHED: adding a team still fails with 55000 tournament_published');
select throws_ok(
  format($$delete from public.teams where id = %L$$, pg_temp.id('team', 31)),
  '55000', 'tournament_published', 'PUBLISHED: deleting a team still fails with 55000 tournament_published');
reset role;
select ok(pg_temp.confirmed(pg_temp.d(31)), 'PUBLISHED: the refused insert and delete do not clear the confirmation');
select is(pg_catalog.to_jsonb(pg_temp.rev(pg_temp.t(4))), (select value from saved where name = 'rev_p'),
  'PUBLISHED: the refused writes left schedule_revision unchanged');

-- == 13. Public reads are unchanged ===============================================
select is(public.get_public_board_v1('s07-roster-tp'), (select value from saved where name = 'board_0'),
  'PUBLIC: get_public_board_v1 output identical before and after confirming');
select is((select pg_catalog.to_jsonb(x) from public.get_public_tournament_v1('s07-roster-tp') as x),
  (select value from saved where name = 'tournament_0'),
  'PUBLIC: get_public_tournament_v1 output identical before and after confirming');
insert into results values ('cancel_published', pg_temp.setc(1, pg_temp.t(4), pg_temp.d(31), false));
select is((select value from results where name = 'cancel_published'), '{"ok":true,"confirmed":false}'::jsonb,
  'PUBLISHED: cancelling is allowed after publication');
select is(public.get_public_board_v1('s07-roster-tp'), (select value from saved where name = 'board_0'),
  'PUBLIC: get_public_board_v1 output identical after cancelling');
select ok(
  (select pg_catalog.bool_and(p.prosrc !~ 'division_roster_confirmations') from pg_catalog.pg_proc as p
   where p.oid in ('public.get_public_board_v1(text)'::regprocedure, 'public.get_public_tournament_v1(text)'::regprocedure)),
  'PUBLIC: neither public RPC reads the new table');
select is(
  (select pg_catalog.array_agg(key order by key) from pg_catalog.jsonb_object_keys(public.get_public_board_v1('s07-roster-tp')) as key),
  (select pg_catalog.array_agg(key order by key) from pg_catalog.jsonb_object_keys((select value from saved where name = 'board_0')) as key),
  'PUBLIC: the board key set is unchanged');

-- == 14. Replace import that fails and is restored (SR5) ===========================
-- replaceTeams: delete the division's teams -> insert the file -> on failure,
-- insert the snapshot back. Three requests; the roster ends identical but
-- unconfirmed (accepted, safe direction).
select is(pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true), '{"ok":true,"confirmed":true}'::jsonb,
  'REPLACE: A1 confirmed before the replace import');
insert into saved values ('a1_roster', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.id, t.name, t.team_no) order by t.team_no)
  from public.teams as t where t.division_id = pg_temp.d(1)));
create temporary table a1_snapshot as select * from public.teams where division_id = pg_temp.d(1);
grant select on a1_snapshot to authenticated;
select lives_ok(
  format($$select pg_temp.as_user(1, %L)$$,
    format($$delete from public.teams where division_id in (%L) and tournament_id = %L$$, pg_temp.d(1), pg_temp.t(1))),
  'REPLACE: request 1, delete the division''s teams');
select pg_temp.request(1);
set local role authenticated;
select throws_ok(
  format($$insert into public.teams (tournament_id, division_id, name, team_no) values (%L, %L, '重複', 1), (%L, %L, '重複', 2)$$,
    pg_temp.t(1), pg_temp.d(1), pg_temp.t(1), pg_temp.d(1)),
  '23505', null, 'REPLACE: request 2, the new rows fail (duplicate name)');
reset role;
select lives_ok(
  format($$select pg_temp.as_user(1, %L)$$,
    $$insert into public.teams select * from pg_temp.a1_snapshot$$),
  'REPLACE: request 3, the snapshot is restored');
select is((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.id, t.name, t.team_no) order by t.team_no)
           from public.teams as t where t.division_id = pg_temp.d(1)),
  (select value from saved where name = 'a1_roster'), 'REPLACE: the roster is identical after the restore');
select ok(not pg_temp.confirmed(pg_temp.d(1)), 'REPLACE: after the failed replace and restore the division is unconfirmed');

-- == 15. copy_division_v1 does not copy the confirmation ===========================
select is(pg_temp.setc(1, pg_temp.t(1), pg_temp.d(1), true), '{"ok":true,"confirmed":true}'::jsonb,
  'COPY: A1 confirmed before copying');
select pg_temp.request(1);
set local role authenticated;
insert into results values ('copy_a1', public.copy_division_v1(pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1))));
reset role;
select is((select value -> 'ok' from results where name = 'copy_a1'), 'true'::jsonb, 'COPY: copy_division_v1 succeeds');
select ok(not pg_temp.confirmed((select (value ->> 'division_id')::uuid from results where name = 'copy_a1')),
  'COPY: the copy has no confirmation row');
select ok(pg_temp.confirmed(pg_temp.d(1)), 'COPY: the source keeps its confirmation');

-- == 16. Division and tournament deletes ===========================================
select is(pg_temp.setc(1, pg_temp.t(5), pg_temp.d(41), true), '{"ok":true,"confirmed":true}'::jsonb, 'DELETE: D1 confirmed');
select is(pg_temp.setc(1, pg_temp.t(5), pg_temp.d(42), true), '{"ok":true,"confirmed":true}'::jsonb, 'DELETE: D2 confirmed');
select is(pg_temp.setc(1, pg_temp.t(6), pg_temp.d(51), true), '{"ok":true,"confirmed":true}'::jsonb, 'DELETE: E1 confirmed');
-- authenticated holds no DELETE on divisions (20260804075834_expand_atomic_schedule.sql
-- revokes it; delete_division is the only client path). The direct delete stays
-- refused and leaves the row; the cascade itself is then run by a privileged
-- delete with the owner's request context, the same path delete_division takes.
select pg_temp.request(1);
set local role authenticated;
select throws_ok(
  format($$delete from public.divisions where id = %L and tournament_id = %L$$, pg_temp.d(41), pg_temp.t(5)),
  '42501', null, 'DELETE: a direct division delete by the owner is still refused by the ACL');
reset role;
select ok(pg_temp.confirmed(pg_temp.d(41)), 'DELETE: the refused delete leaves the D1 row');
select pg_temp.request(1);
select lives_ok(
  format($$delete from public.divisions where id = %L and tournament_id = %L$$, pg_temp.d(41), pg_temp.t(5)),
  'DELETE: a privileged delete of D1 (teams cascade fires the trigger) runs without error');
select ok(not pg_temp.confirmed(pg_temp.d(41)), 'DELETE: the D1 row went with the division');
select pg_temp.request(1);
set local role authenticated;
insert into results values ('delete_d2', public.delete_division(pg_temp.t(5), pg_temp.d(42), pg_temp.rev(pg_temp.t(5)), 'D2'));
reset role;
select is((select value -> 'ok' from results where name = 'delete_d2'), 'true'::jsonb,
  'DELETE: delete_division succeeds on a confirmed division');
select ok(not pg_temp.confirmed(pg_temp.d(42)), 'DELETE: the D2 row went with the division');
select lives_ok(
  format($$select pg_temp.as_user(1, %L)$$, format($$delete from public.tournaments where id = %L$$, pg_temp.t(6))),
  'DELETE: the owner deletes an unpublished tournament with a confirmed division without error');
select ok(not exists (select 1 from public.tournaments where id = pg_temp.t(6)), 'DELETE: tournament TE is gone');
select ok(not exists (select 1 from public.division_roster_confirmations where tournament_id = pg_temp.t(6)),
  'DELETE: no confirmation row of TE is left');

-- == 17. cancel_tournament is not affected ==========================================
select is(pg_temp.setc(1, pg_temp.t(7), pg_temp.d(61), true), '{"ok":true,"confirmed":true}'::jsonb,
  'CANCEL TOURNAMENT: C1 confirmed while published');
insert into saved values ('c1_row', pg_temp.row_of(pg_temp.d(61)));
select pg_temp.request(1);
set local role authenticated;
insert into results values ('cancel_tc', public.cancel_tournament(pg_temp.t(7), pg_temp.rev(pg_temp.t(7)), 'S07 TC'));
reset role;
select is((select value -> 'ok' from results where name = 'cancel_tc'), 'true'::jsonb,
  'CANCEL TOURNAMENT: cancel_tournament succeeds with a confirmed division');
select is(pg_temp.row_of(pg_temp.d(61)), (select value from saved where name = 'c1_row'),
  'CANCEL TOURNAMENT: the confirmation row is left as it was');

select * from finish();
rollback;
