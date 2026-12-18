begin;
select no_plan();

-- M8 (20261010090000_competition_rules): division details, tournament_rules,
-- set_rules_public_v1, get_public_rules_v1 and the publish whitelist (#14,
-- plan §2, §5, §8, §10.2). Run ONLY through the rollback runner:
--
--   scripts/pgtap-rollback-run.sh \
--     supabase/migrations/20261010090000_competition_rules.sql \
--     supabase/test-fixtures/competition_rules_cases.sql \
--     supabase/tests/competition_rules_test.sql
--
-- (Also passes against a database that already has M8: M8 is safe to re-run.)
-- The fixture defines rules_sections_cases from src/lib/rules/sections.cases.json,
-- the table vitest checks normalizeRulesDocument against.

create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.end_request()
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', '', true);
  perform pg_catalog.set_config('request.jwt.claims', '', true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

-- Rows affected by one statement, run as the CURRENT role (RLS applies).
create function pg_temp.row_count(p_sql text)
returns bigint language plpgsql as $$
declare
  affected bigint;
begin
  execute p_sql;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

-- Every key path of a jsonb value; array elements are written [].
create function pg_temp.key_paths(p_value jsonb, p_prefix text default '')
returns setof text language plpgsql immutable as $$
declare
  entry record;
  element jsonb;
begin
  if pg_catalog.jsonb_typeof(p_value) = 'object' then
    for entry in select key, value from pg_catalog.jsonb_each(p_value) loop
      return next p_prefix || case when p_prefix = '' then '' else '.' end || entry.key;
      return query select * from pg_temp.key_paths(
        entry.value, p_prefix || case when p_prefix = '' then '' else '.' end || entry.key);
    end loop;
  elsif pg_catalog.jsonb_typeof(p_value) = 'array' then
    for element in select value from pg_catalog.jsonb_array_elements(p_value) loop
      return next p_prefix || '[]';
      return query select * from pg_temp.key_paths(element, p_prefix || '[]');
    end loop;
  end if;
end;
$$;

-- A 14-chapter document: chapters in p_hidden are hidden; every body says
-- "body of <key>" so a leak of a hidden chapter's text is visible; plus one
-- custom appendix chapter.
create function pg_temp.doc(p_hidden text[] default '{}')
returns jsonb language sql immutable as $$
  select pg_catalog.jsonb_build_object('version', 1, 'sections',
    (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
       'key', builtin.key,
       'hidden', builtin.key = any (p_hidden),
       'body', 'body of ' || builtin.key
     ) order by builtin.ordinality)
     from pg_catalog.unnest(array[
       'purpose', 'organizers', 'coHosts', 'dates', 'times', 'venue', 'eligibility',
       'registration', 'competition', 'regulations', 'penalties', 'appeals', 'awards',
       'supplementary'
     ]) with ordinality as builtin(key, ordinality))
    || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
       'key', 'custom:0000abcd', 'hidden', 'custom:0000abcd' = any (p_hidden),
       'title', '附件：同意書', 'body', 'body of custom')))
$$;

-- Results of get_public_rules_v1 captured under anon / another user.
create temporary table public_rules_out (
  label text primary key,
  caller text not null,
  result jsonb
) on commit drop;
grant select, insert on public_rules_out to anon, authenticated;
grant execute on function pg_temp.row_count(text) to authenticated, anon;

insert into auth.users (id, email) values
  ('e8000000-0000-4000-8000-000000000001', 'rules14-owner@example.test'),
  ('e8000000-0000-4000-8000-000000000002', 'rules14-other@example.test');

-- ---------------------------------------------------------------------------
-- Fixture (as postgres, no request user)
--   T1 rules14-draft  owner, unpublished: two days, two divisions, a stage,
--                     a team and a court (which must never leave the RPC)
--   T2 rules14-live   owner, published later
--   T3 rules14-other  another user, its own public rules (cross check)
--   T4 rules14-empty  owner, nothing to show
-- ---------------------------------------------------------------------------
select pg_temp.end_request();
insert into public.tournaments (id, owner_id, name, venue, public_slug, units) values
  ('e8100000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', 'Rules Draft', 'Hall One', 'rules14-draft',
   '{"host":["主辦協會"],"supervisor":["指導單位"],"coHost":["協辦單位"],"sponsor":["贊助公司"]}'),
  ('e8100000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000001', 'Rules Live', 'Hall Two', 'rules14-live', '{}'),
  ('e8100000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000002', 'Rules Other', 'Other Hall', 'rules14-other', '{}'),
  ('e8100000-0000-4000-8000-000000000004', 'e8000000-0000-4000-8000-000000000001', 'Rules Empty', null, 'rules14-empty', '{}');

insert into public.event_days (id, tournament_id, day_date, day_order, start_minute, end_minute, breaks) values
  ('e8300000-0000-4000-8000-000000000001', 'e8100000-0000-4000-8000-000000000001', '2026-11-28', 1, 510, 1080,
   '[{"startMinute":720,"durationMinutes":60,"label":"secret break"}]'),
  ('e8300000-0000-4000-8000-000000000002', 'e8100000-0000-4000-8000-000000000001', '2026-11-29', 2, 480, 1020, '[]'),
  ('e8300000-0000-4000-8000-000000000003', 'e8100000-0000-4000-8000-000000000003', '2026-12-05', 1, 540, 1020, '[]');

insert into public.divisions (id, tournament_id, name, division_order) values
  ('e8200000-0000-4000-8000-000000000001', 'e8100000-0000-4000-8000-000000000001', 'Open Div', 1),
  ('e8200000-0000-4000-8000-000000000002', 'e8100000-0000-4000-8000-000000000001', 'Women Div', 2),
  ('e8200000-0000-4000-8000-000000000003', 'e8100000-0000-4000-8000-000000000002', 'Live Div', 1),
  ('e8200000-0000-4000-8000-000000000004', 'e8100000-0000-4000-8000-000000000003', 'Other Div', 1);

insert into public.division_days (tournament_id, division_id, event_day_id, start_minute, end_minute, window_no) values
  ('e8100000-0000-4000-8000-000000000001', 'e8200000-0000-4000-8000-000000000001', 'e8300000-0000-4000-8000-000000000001', null, null, 1),
  ('e8100000-0000-4000-8000-000000000001', 'e8200000-0000-4000-8000-000000000002', 'e8300000-0000-4000-8000-000000000001', 780, 1020, 1),
  ('e8100000-0000-4000-8000-000000000001', 'e8200000-0000-4000-8000-000000000002', 'e8300000-0000-4000-8000-000000000002', null, null, 1),
  ('e8100000-0000-4000-8000-000000000003', 'e8200000-0000-4000-8000-000000000004', 'e8300000-0000-4000-8000-000000000003', null, null, 1);

insert into public.courts (id, tournament_id, court_no, name) values
  ('e8600000-0000-4000-8000-000000000001', 'e8100000-0000-4000-8000-000000000001', 1, 'Secret Court');

insert into public.teams (id, tournament_id, division_id, name, team_no, leader) values
  ('e8500000-0000-4000-8000-000000000001', 'e8100000-0000-4000-8000-000000000001', 'e8200000-0000-4000-8000-000000000001', 'Secret Team', 1, 'Secret Leader');

-- Stage configs carry every whitelisted key plus keys that must stay inside,
-- including a uuid. Inserted with triggers off: the config guards are not
-- what this test is about.
set session_replication_role = replica;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  ('e8400000-0000-4000-8000-000000000001', 'e8100000-0000-4000-8000-000000000001', 'e8200000-0000-4000-8000-000000000001', 1, 'Group Stage', 'round_robin',
   '{"format":"round_robin","pointsToWin":13,"time":{"mode":"ends","minutes":45,"endsLimit":8,"minutesPerEnd":6,"bufferMinutes":10,"secret":"e8500000-0000-4000-8000-000000000001"},"groupCount":2,"roundCount":3,"advanceCount":null,"grandFinal":"reset","tiebreakRule":"h2h-ratio-v1","crossGroupRule":"stats-v1","finalRankingRule":"bands-v1","pairingRule":"seeded","byeRule":"x","groupMethod":"snake","sameUnit":"avoid","placementScope":4,"groupAdvanceCounts":[2,2],"tieMode":"x","teamIds":["e8500000-0000-4000-8000-000000000001"]}'),
  ('e8400000-0000-4000-8000-000000000002', 'e8100000-0000-4000-8000-000000000003', 'e8200000-0000-4000-8000-000000000004', 1, 'Other Stage', 'single_elim',
   '{"format":"single_elim","pointsToWin":13,"time":{"mode":"open","minutes":45,"bufferMinutes":10},"advanceCount":null}');
set session_replication_role = origin;

-- ---------------------------------------------------------------------------
-- 1. Existing writes are unaffected; new division columns as the owner
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;

select is(
  pg_temp.row_count($q$update public.tournaments set name = 'Rules Draft Renamed' where id = 'e8100000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'owner UPDATE of tournaments.name still affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.tournaments set units = '{"host":["主辦協會"],"supervisor":["指導單位"],"coHost":["協辦單位"],"sponsor":["贊助公司"],"executor":["承辦單位"]}' where id = 'e8100000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'owner UPDATE of tournaments.units still affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.divisions set name = 'Open Division' where id = 'e8200000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'owner rename of a division (renameDivision) still affects 1 row'
);
select is(
  pg_temp.row_count($q$insert into public.divisions (tournament_id, name, division_order) values ('e8100000-0000-4000-8000-000000000004', 'Single Insert', 1)$q$),
  1::bigint, 'owner single INSERT of a division (insertDivision) affects 1 row'
);
select is(
  pg_temp.row_count($q$insert into public.divisions (tournament_id, name, division_order) values ('e8100000-0000-4000-8000-000000000004', 'Batch A', 2), ('e8100000-0000-4000-8000-000000000004', 'Batch B', 3)$q$),
  2::bigint, 'owner batch INSERT of divisions (insertDivisions) affects 2 rows'
);
select is(
  pg_temp.row_count($q$update public.divisions set team_cap = 32, play_format = 'triples', target_distance_min = 6, target_distance_max = 10 where id = 'e8200000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'owner UPDATE of the new division details affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.divisions set team_cap = 8, play_format = 'custom', play_format_custom = '混合 3 對 3', target_distance_min = 7, target_distance_max = 7 where id = 'e8200000-0000-4000-8000-000000000002'$q$),
  1::bigint, 'owner UPDATE to a custom play format affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.divisions set play_format_custom = '二十個字二十個字二十個字二十個字二十個字' where id = 'e8200000-0000-4000-8000-000000000002'$q$),
  1::bigint, 'a 20-character custom play format is accepted'
);
select is(
  pg_temp.row_count($q$update public.divisions set name = 'Women Division' where id = 'e8200000-0000-4000-8000-000000000002'$q$),
  1::bigint, 'renaming a division that has a custom format affects 1 row'
);

-- Division detail CHECKs, as the owner.
select throws_ok($q$update public.divisions set team_cap = 1 where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'team_cap 1 is refused');
select throws_ok($q$update public.divisions set team_cap = 513 where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'team_cap 513 is refused');
select throws_ok($q$update public.divisions set play_format = 'singles', play_format_custom = null where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'play_format singles is refused');
select throws_ok($q$update public.divisions set play_format = 'custom', play_format_custom = null where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'custom without text is refused');
select throws_ok($q$update public.divisions set play_format = 'doubles', play_format_custom = '混合' where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'custom text on a non-custom format is refused');
select throws_ok($q$update public.divisions set play_format = null, play_format_custom = '混合' where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'custom text with a null play_format is refused');
select throws_ok($q$update public.divisions set play_format_custom = '二十個字二十個字二十個字二十個字二十個字多' where id = 'e8200000-0000-4000-8000-000000000002'$q$,
  '23514', null, 'a 21-character custom play format is refused');
select throws_ok($q$update public.divisions set play_format_custom = E'混合\u202E3' where id = 'e8200000-0000-4000-8000-000000000002'$q$,
  '23514', null, 'a custom play format with a bidi override is refused');
select throws_ok($q$update public.divisions set play_format_custom = ' 混合' where id = 'e8200000-0000-4000-8000-000000000002'$q$,
  '23514', null, 'a custom play format with a leading space is refused');
select throws_ok($q$update public.divisions set play_format_custom = '混合 ' where id = 'e8200000-0000-4000-8000-000000000002'$q$,
  '23514', null, 'a custom play format with a trailing space is refused');
select throws_ok($q$update public.divisions set target_distance_min = 6, target_distance_max = null where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'only a minimum distance is refused');
select throws_ok($q$update public.divisions set target_distance_min = 11, target_distance_max = 10 where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a minimum distance above the maximum is refused');
select throws_ok($q$update public.divisions set target_distance_min = 0, target_distance_max = 10 where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'distance 0 is refused');
select throws_ok($q$update public.divisions set target_distance_min = 6, target_distance_max = 21 where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'distance 21 is refused');
select throws_ok($q$insert into public.divisions (tournament_id, name, division_order, team_cap) values ('e8100000-0000-4000-8000-000000000004', 'With Cap', 9, 16)$q$,
  '42501', null, 'authenticated cannot INSERT the new columns (no column grant)');
reset role;

-- reorder_division is SECURITY DEFINER: its CHECK evaluation (custom text)
-- runs as the function owner, after the revoke on public_text_valid_v1.
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.reorder_division(
    'e8100000-0000-4000-8000-000000000001', 'e8200000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = 'e8100000-0000-4000-8000-000000000001'),
    'up') ->> 'ok',
  'true', 'reorder_division moves a division whose play format is custom'
);
reset role;
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.reorder_division(
    'e8100000-0000-4000-8000-000000000001', 'e8200000-0000-4000-8000-000000000002',
    (select schedule_revision from public.tournaments where id = 'e8100000-0000-4000-8000-000000000001'),
    'down') ->> 'ok',
  'true', 'and moves it back'
);
reset role;
select is(
  (select pg_catalog.string_agg(name || ':' || division_order, ',' order by division_order)
   from public.divisions where tournament_id = 'e8100000-0000-4000-8000-000000000001'),
  'Open Division:1,Women Division:2', 'the division order is back to the fixture order'
);

-- ---------------------------------------------------------------------------
-- 2. tournament_rules as the owner: insert, CAS-style update, CHECKs
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;

select is(
  pg_temp.row_count($q$insert into public.tournament_rules (tournament_id) values ('e8100000-0000-4000-8000-000000000004')$q$),
  1::bigint, 'owner INSERT of a default rules row affects 1 row'
);
select is(
  pg_temp.row_count($q$insert into public.tournament_rules (tournament_id, sections, registration_deadline, registration_url, contacts, entry_fee, award_rule) values (
    'e8100000-0000-4000-8000-000000000001',
    '{"version":1,"sections":[{"key":"purpose","hidden":false,"body":"first"}]}',
    '2026-11-20', 'https://example.com/signup?x=1',
    '[{"name":"風松君","phone":"02-1234-5678","email":"wang@example.com"},{"name":"林","phone":null,"email":null},{"name":"陳"}]',
    '每隊 1800 元',
    '[{"minTeams":3,"places":1},{"minTeams":6,"places":2},{"minTeams":10,"places":2}]')$q$),
  1::bigint, 'owner INSERT with every field affects 1 row'
);
select is(
  (select revision from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000001'),
  0::bigint, 'a new row starts at revision 0'
);
select is(
  pg_temp.row_count($q$update public.tournament_rules set sections = '{"version":1,"sections":[{"key":"purpose","hidden":false,"body":"second"}]}' where tournament_id = 'e8100000-0000-4000-8000-000000000001' and revision = 0$q$),
  1::bigint, 'owner CAS UPDATE at the current revision affects 1 row'
);
select is(
  pg_temp.row_count($q$update public.tournament_rules set sections = '{"version":1,"sections":[{"key":"purpose","hidden":false,"body":"stale"}]}' where tournament_id = 'e8100000-0000-4000-8000-000000000001' and revision = 0$q$),
  0::bigint, 'a CAS UPDATE at a stale revision affects 0 rows'
);
select throws_ok(
  $q$insert into public.tournament_rules (tournament_id) values ('e8100000-0000-4000-8000-000000000001')$q$,
  '23505', null, 'a second first-INSERT for the same tournament hits the primary key'
);

-- registration_url
select throws_ok($q$update public.tournament_rules set registration_url = 'http://example.com' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'an http: link is refused');
select throws_ok($q$update public.tournament_rules set registration_url = 'javascript:alert(1)' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a javascript: link is refused');
select throws_ok($q$update public.tournament_rules set registration_url = 'https://example.com/a b' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a link with a space is refused');
select throws_ok($q$update public.tournament_rules set registration_url = 'https://example.com/<x>' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a link with < is refused');
select throws_ok($q$update public.tournament_rules set registration_url = 'https://a@b.example.com/' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a link with userinfo is refused');
select throws_ok($q$update public.tournament_rules set registration_url = E'https://example.com\\@evil.example/' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a link with a backslash is refused');
select throws_ok($q$update public.tournament_rules set registration_url = 'https://' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a link with no host is refused');
select throws_ok($q$update public.tournament_rules set registration_url = 'https://example.com/' || pg_catalog.repeat('a', 481) where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a 501-character link is refused');
select is(
  pg_temp.row_count($q$update public.tournament_rules set registration_url = 'https://example.com/' || pg_catalog.repeat('a', 480) where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'a 500-character link is accepted'
);

-- contacts
select throws_ok($q$update public.tournament_rules set contacts = '[{"name":"a"},{"name":"b"},{"name":"c"},{"name":"d"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'four contacts are refused');
select throws_ok($q$update public.tournament_rules set contacts = '[{"phone":"0912345678"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a contact without a name is refused');
select throws_ok($q$update public.tournament_rules set contacts = '[{"name":"a","note":"x"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a contact with an extra property is refused');
select throws_ok($q$update public.tournament_rules set contacts = E'[{"name":"a\\u202Eb"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a contact name with a bidi override is refused');
select throws_ok($q$update public.tournament_rules set contacts = '[{"name":"a","phone":"12345"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a 5-character phone is refused');
select throws_ok($q$update public.tournament_rules set contacts = '[{"name":"a","email":"a@b"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'an email without a dotted domain is refused');
select throws_ok($q$update public.tournament_rules set contacts = '[{"name":"a","email":"a?b@example.com"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'an email with ? is refused');
select throws_ok($q$update public.tournament_rules set contacts = '{"name":"a"}' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'contacts that are not an array are refused');

-- entry_fee
select throws_ok($q$update public.tournament_rules set entry_fee = E'a\nb' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a two-line fee is refused');
select throws_ok($q$update public.tournament_rules set entry_fee = pg_catalog.repeat('元', 201) where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a 201-character fee is refused');

-- award_rule
select throws_ok($q$update public.tournament_rules set award_rule = '[{"minTeams":6,"places":2},{"minTeams":6,"places":3}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'tiers whose minTeams does not increase are refused');
select throws_ok($q$update public.tournament_rules set award_rule = '[{"minTeams":3,"places":2},{"minTeams":6,"places":1}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'tiers whose places decrease are refused');
select throws_ok($q$update public.tournament_rules set award_rule = '[{"minTeams":0,"places":1}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'minTeams 0 is refused');
select throws_ok($q$update public.tournament_rules set award_rule = '[{"minTeams":3,"places":17}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, '17 places are refused');
select throws_ok($q$update public.tournament_rules set award_rule = '[{"minTeams":3,"places":1,"note":"x"}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a tier with an extra property is refused');
select throws_ok($q$update public.tournament_rules set award_rule = '[{"minTeams":3.5,"places":1}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a fractional minTeams is refused');
select throws_ok($q$update public.tournament_rules set award_rule = '[]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'an empty award rule is refused (null means none)');
select throws_ok($q$update public.tournament_rules set award_rule = '[{"minTeams":1,"places":1},{"minTeams":2,"places":1},{"minTeams":3,"places":1},{"minTeams":4,"places":1},{"minTeams":5,"places":1},{"minTeams":6,"places":1},{"minTeams":7,"places":1},{"minTeams":8,"places":1},{"minTeams":9,"places":1}]' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'nine tiers are refused');

-- sections, as the owner (the full table runs below)
select throws_ok($q$update public.tournament_rules set sections = '{"version":1,"sections":[{"key":"purpose","hidden":false,"body":""},{"key":"purpose","hidden":false,"body":""}]}' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a duplicate chapter key is refused');
select throws_ok($q$update public.tournament_rules set sections = '{"version":1,"sections":[{"key":"purpose","hidden":"false","body":""}]}' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'hidden as the string "false" is refused');
select throws_ok($q$update public.tournament_rules set sections = '{"version":1,"sections":[{"key":"purpose","body":""}]}' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a chapter without hidden is refused');
select throws_ok($q$update public.tournament_rules set sections = E'{"version":1,"sections":[{"key":"purpose","hidden":false,"body":"a\\u0007b"}]}' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a body with U+0007 is refused');
select throws_ok($q$update public.tournament_rules set sections = E'{"version":1,"sections":[{"key":"purpose","hidden":false,"body":"a\\u202Eb"}]}' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '23514', null, 'a body with U+202E is refused');
reset role;

-- The shared case table (src/lib/rules/sections.cases.json), one test each.
select is(private.rules_sections_valid_v1(input), expected, 'sections case: ' || label)
from rules_sections_cases
order by label;

-- The shared case table (src/lib/rules/registration-url.cases.json), one test each.
select is(private.rules_url_valid_v1(input), expected, 'url case: ' || label)
from rules_url_cases
order by label;

-- award_rule: canonical integers and a size cap (no 1.000000, no long decimals).
select is(
  pg_catalog.jsonb_build_array(
    private.rules_award_rule_valid_v1('[{"minTeams":1,"places":1},{"minTeams":2,"places":2},{"minTeams":3,"places":3},{"minTeams":4,"places":4},{"minTeams":5,"places":5},{"minTeams":6,"places":6},{"minTeams":7,"places":7},{"minTeams":512,"places":16}]'),
    private.rules_award_rule_valid_v1('[{"minTeams":1.000000,"places":1}]'),
    private.rules_award_rule_valid_v1('[{"minTeams":3,"places":1.0}]'),
    private.rules_award_rule_valid_v1(('[{"minTeams":1.' || pg_catalog.repeat('0', 2000) || ',"places":1}]')::jsonb),
    private.rules_award_rule_valid_v1('[{"minTeams":-1,"places":1}]')
  ),
  '[true, false, false, false, false]'::jsonb,
  'award_rule: 8 canonical tiers pass; 1.000000, 1.0, a 2000-digit decimal and -1 are refused'
);
select ok(
  pg_catalog.octet_length('[{"minTeams":1.000000,"places":1}]'::jsonb::text) > 0
  and ('[{"minTeams":1.000000,"places":1}]'::jsonb -> 0 -> 'minTeams')::text = '1.000000',
  'jsonb keeps the scale of a decimal (what the canonical-integer check relies on)'
);

-- ---------------------------------------------------------------------------
-- 3. tournament_rules: other users, anon, column privileges
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.tournament_rules
   where tournament_id in ('e8100000-0000-4000-8000-000000000001', 'e8100000-0000-4000-8000-000000000004')),
  0, 'another signed-in user reads none of the owner''s rules rows'
);
select is(
  pg_temp.row_count($q$update public.tournament_rules set entry_fee = 'hijack' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$),
  0::bigint, 'another user''s UPDATE affects 0 rows'
);
select throws_ok(
  $q$insert into public.tournament_rules (tournament_id) values ('e8100000-0000-4000-8000-000000000002')$q$,
  '42501', null, 'another user cannot INSERT rules for the owner''s tournament'
);
select is(
  pg_temp.row_count($q$insert into public.tournament_rules (tournament_id, sections) values ('e8100000-0000-4000-8000-000000000003', '{"version":1,"sections":[{"key":"purpose","hidden":false,"body":"other purpose"}]}')$q$),
  1::bigint, 'the other user writes rules for their own tournament'
);
reset role;

select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $q$insert into public.tournament_rules (tournament_id, published_at) values ('e8100000-0000-4000-8000-000000000002', pg_catalog.now())$q$,
  '42501', null, 'authenticated cannot INSERT published_at'
);
select throws_ok(
  $q$insert into public.tournament_rules (tournament_id, revision) values ('e8100000-0000-4000-8000-000000000002', 5)$q$,
  '42501', null, 'authenticated cannot INSERT revision'
);
select throws_ok(
  $q$insert into public.tournament_rules (tournament_id, content_updated_at) values ('e8100000-0000-4000-8000-000000000002', '2000-01-01')$q$,
  '42501', null, 'authenticated cannot INSERT content_updated_at'
);
select throws_ok(
  $q$insert into public.tournament_rules (tournament_id, created_at) values ('e8100000-0000-4000-8000-000000000002', '2000-01-01')$q$,
  '42501', null, 'authenticated cannot INSERT created_at'
);
select throws_ok(
  $q$update public.tournament_rules set published_at = pg_catalog.now() where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '42501', null, 'authenticated cannot UPDATE published_at'
);
select throws_ok(
  $q$update public.tournament_rules set revision = 99 where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '42501', null, 'authenticated cannot UPDATE revision'
);
select throws_ok(
  $q$update public.tournament_rules set content_updated_at = pg_catalog.now() where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '42501', null, 'authenticated cannot UPDATE content_updated_at'
);
select throws_ok(
  $q$update public.tournament_rules set tournament_id = 'e8100000-0000-4000-8000-000000000002' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$,
  '42501', null, 'authenticated cannot UPDATE tournament_id'
);
select throws_ok(
  $q$delete from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000004'$q$,
  '42501', null, 'authenticated cannot DELETE rules rows'
);
reset role;

select pg_temp.end_request();
set local role anon;
select throws_ok(
  $q$select * from public.tournament_rules$q$,
  '42501', null, 'anon SELECT on tournament_rules is permission denied'
);
reset role;

select ok(
  not exists (
    select 1 from pg_catalog.pg_class as relation, pg_catalog.aclexplode(relation.relacl) as acl
    where relation.oid = 'public.tournament_rules'::regclass
      and acl.grantee in (0, 'anon'::regrole::oid)
  ),
  'neither PUBLIC nor anon holds any privilege on tournament_rules'
);
select ok(
  not exists (
    select 1 from pg_catalog.pg_attribute as attribute, pg_catalog.aclexplode(attribute.attacl) as acl
    where attribute.attrelid = 'public.tournament_rules'::regclass
      and acl.grantee in (0, 'anon'::regrole::oid)
  ),
  'neither PUBLIC nor anon holds a column privilege on tournament_rules'
);
select is(
  (select pg_catalog.string_agg(policy.polname || ':' || policy.polcmd::text, ',' order by policy.polname)
   from pg_catalog.pg_policy as policy where policy.polrelid = 'public.tournament_rules'::regclass),
  'tournament_rules_owner_insert:a,tournament_rules_owner_select:r,tournament_rules_owner_update:w',
  'only owner select / insert / update policies exist (no delete, no anon)'
);
select ok(
  (select pg_catalog.bool_and(policy.polroles = array['authenticated'::regrole::oid])
   from pg_catalog.pg_policy as policy where policy.polrelid = 'public.tournament_rules'::regclass),
  'every tournament_rules policy is for authenticated only'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.tournament_rules'::regclass),
  'RLS is enabled on tournament_rules'
);

-- ---------------------------------------------------------------------------
-- 4. The touch trigger
-- ---------------------------------------------------------------------------
select pg_temp.end_request();
insert into public.tournament_rules (tournament_id, revision, published_at, created_at, content_updated_at)
values ('e8100000-0000-4000-8000-000000000002', 42, '2020-01-01', '2000-01-01', '2000-01-01');
select is(
  (select pg_catalog.jsonb_build_array(revision, published_at, created_at = pg_catalog.now(), content_updated_at = pg_catalog.now())
   from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000002'),
  '[0, null, true, true]'::jsonb,
  'INSERT forces revision 0, published_at null and both timestamps to now(), whatever was sent'
);

set session_replication_role = replica;
update public.tournament_rules
set revision = 7, content_updated_at = '2001-01-01', created_at = '2001-01-01'
where tournament_id = 'e8100000-0000-4000-8000-000000000002';
set session_replication_role = origin;

update public.tournament_rules set published_at = pg_catalog.now()
where tournament_id = 'e8100000-0000-4000-8000-000000000002';
select is(
  (select pg_catalog.jsonb_build_array(revision, content_updated_at = '2001-01-01'::timestamptz, published_at is not null)
   from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000002'),
  '[7, true, true]'::jsonb,
  'changing only published_at keeps revision and content_updated_at'
);
update public.tournament_rules set entry_fee = null, published_at = null
where tournament_id = 'e8100000-0000-4000-8000-000000000002';
select is(
  (select revision from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000002'),
  7::bigint, 'writing the same content does not bump revision'
);
update public.tournament_rules set entry_fee = '500 元', revision = 1000, created_at = pg_catalog.now()
where tournament_id = 'e8100000-0000-4000-8000-000000000002';
select is(
  (select pg_catalog.jsonb_build_array(revision, content_updated_at = pg_catalog.now(), created_at = '2001-01-01'::timestamptz)
   from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000002'),
  '[8, true, true]'::jsonb,
  'a content change bumps revision by one and sets content_updated_at; revision and created_at sent are ignored'
);
select throws_ok(
  $q$update public.tournament_rules set tournament_id = 'e8100000-0000-4000-8000-000000000003' where tournament_id = 'e8100000-0000-4000-8000-000000000002'$q$,
  '55000', 'tournament_rules_tournament_id_immutable', 'tournament_id cannot change even for a privileged writer'
);
select is(
  (select pg_catalog.string_agg(trigger.tgname || ':' || trigger.tgtype || ':' || trigger.tgfoid::regprocedure::text, ',')
   from pg_catalog.pg_trigger as trigger
   where trigger.tgrelid = 'public.tournament_rules'::regclass and not trigger.tgisinternal
     and trigger.tgname not like '%\_notify\_public\_board\_%'),
  'tournament_rules_touch:23:private.tournament_rules_touch()',
  'the only trigger on tournament_rules is the BEFORE INSERT OR UPDATE touch (no publish guard)'
);

-- ---------------------------------------------------------------------------
-- 5. Function privileges
-- ---------------------------------------------------------------------------
create temporary table m8_functions (signature text primary key) on commit drop;
insert into m8_functions values
  ('private.rules_sections_valid_v1(jsonb)'),
  ('private.rules_text_valid_v1(text,integer)'),
  ('private.rules_url_valid_v1(text)'),
  ('private.rules_contacts_valid_v1(jsonb)'),
  ('private.rules_award_rule_valid_v1(jsonb)');

select ok(
  (select pg_catalog.bool_and(
     pg_catalog.has_function_privilege('authenticated', signature, 'EXECUTE')
     and pg_catalog.has_function_privilege('service_role', signature, 'EXECUTE')
     and not pg_catalog.has_function_privilege('anon', signature, 'EXECUTE'))
   from m8_functions),
  'the five validators: authenticated and service_role execute, anon does not'
);
select ok(
  not exists (
    select 1 from m8_functions, pg_catalog.aclexplode((select proacl from pg_catalog.pg_proc
      where oid = m8_functions.signature::regprocedure)) as acl
    where acl.grantee = 0
  ),
  'PUBLIC holds EXECUTE on none of the validators'
);
select ok(
  (select pg_catalog.bool_and(procedure.provolatile = 'i' and not procedure.prosecdef
     and procedure.proconfig = array['search_path=""'])
   from m8_functions join pg_catalog.pg_proc as procedure on procedure.oid = m8_functions.signature::regprocedure),
  'the validators are immutable, not SECURITY DEFINER, with an empty search_path'
);
select ok(
  pg_catalog.has_function_privilege('authenticated', 'private.public_text_valid_v1(text,integer)', 'EXECUTE'),
  'authenticated still executes public_text_valid_v1 (the play_format_custom CHECK needs it)'
);
select is(
  (select coalesce(procedure.proacl::text, '') from pg_catalog.pg_proc as procedure
   where procedure.oid = 'private.rules_visible_sections_v1(jsonb)'::regprocedure),
  '{postgres=X/postgres}', 'the visible-chapters helper is executable by its owner only'
);
select is(
  (select coalesce(procedure.proacl::text, '') from pg_catalog.pg_proc as procedure
   where procedure.oid = 'private.tournament_rules_touch()'::regprocedure),
  '{postgres=X/postgres}', 'the trigger function is revoked from everyone but its owner'
);
select ok(
  (select pg_catalog.bool_and(procedure.prosecdef and procedure.proconfig = array['search_path=""'])
   from pg_catalog.pg_proc as procedure
   where procedure.oid in ('public.set_rules_public_v1(uuid,boolean)'::regprocedure,
                           'public.get_public_rules_v1(text)'::regprocedure)),
  'both RPCs are SECURITY DEFINER with an empty search_path'
);
select is(
  (select procedure.proacl::text from pg_catalog.pg_proc as procedure
   where procedure.oid = 'public.set_rules_public_v1(uuid,boolean)'::regprocedure),
  '{postgres=X/postgres,authenticated=X/postgres}',
  'set_rules_public_v1: authenticated only (no PUBLIC, anon or service_role)'
);
select is(
  (select procedure.proacl::text from pg_catalog.pg_proc as procedure
   where procedure.oid = 'public.get_public_rules_v1(text)'::regprocedure),
  '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres}',
  'get_public_rules_v1: anon and authenticated only'
);
select ok(
  not pg_catalog.has_function_privilege('anon', 'public.set_rules_public_v1(uuid,boolean)', 'EXECUTE')
  and pg_catalog.has_function_privilege('anon', 'public.get_public_rules_v1(text)', 'EXECUTE'),
  'anon cannot call set_rules_public_v1 but can call get_public_rules_v1'
);

-- Compared with roster_and_units, the M8 divisions and Item 146 T6 stages
-- tiebreak branches differ. Normalize the divisions branch and pin the body with T6.
select is(
  (select pg_catalog.md5(pg_catalog.replace(
     procedure.prosrc,
     $branch$      elsif tg_table_name = 'divisions'
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ]) then$branch$,
     $branch$      elsif tg_table_name = 'divisions'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then$branch$
   )) || '|' || procedure.proacl::text || '|' || procedure.prosecdef::text
   from pg_catalog.pg_proc as procedure
   where procedure.oid = 'private.guard_published_tournament_settings()'::regprocedure),
  '121ef37a940f3d419397c6e154fa548c|{postgres=X/postgres}|true',
  'the publish guard has the updated divisions and Item 146 T6 stages tiebreak branches (same ACL, still SECURITY DEFINER)'
);

-- ---------------------------------------------------------------------------
-- 6. set_rules_public_v1
-- ---------------------------------------------------------------------------
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_rules_public_v1(null, true), '{"ok": false, "code": "invalid"}'::jsonb, 'a null tournament is invalid');
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000001', null), '{"ok": false, "code": "invalid"}'::jsonb, 'a null switch is invalid');
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000003', true), '{"ok": false, "code": "not_found"}'::jsonb, 'someone else''s tournament is not_found');
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-0000000000ff', true), '{"ok": false, "code": "not_found"}'::jsonb, 'a missing tournament is the same not_found');
reset role;

select pg_temp.end_request();
delete from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000002';
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000002', true), '{"ok": false, "code": "no_rules"}'::jsonb, 'a tournament without a rules row is no_rules');
-- T4: default document (every built-in visible, all empty), no venue, units, days or divisions details.
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000004', true), '{"ok": false, "code": "empty_rules"}'::jsonb, 'an empty document with no system data is empty_rules');
select is(
  pg_temp.row_count($q$update public.tournament_rules set sections = pg_temp.doc(array['purpose','organizers','coHosts','dates','times','venue','eligibility','registration','competition','regulations','penalties','appeals','awards','supplementary','custom:0000abcd']) where tournament_id = 'e8100000-0000-4000-8000-000000000004'$q$),
  1::bigint, 'T4: every chapter hidden, each with text'
);
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000004', true), '{"ok": false, "code": "empty_rules"}'::jsonb, 'all chapters hidden is empty_rules even with text');
select is(
  pg_temp.row_count($q$update public.tournament_rules set sections = '{"version":1,"sections":[{"key":"purpose","hidden":true,"body":""}]}', award_rule = '[{"minTeams":3,"places":1}]' where tournament_id = 'e8100000-0000-4000-8000-000000000004'$q$),
  1::bigint, 'T4: no text, but an award rule and the awards chapter absent (= visible)'
);
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000004', true) ->> 'ok', 'true', 'a visible chapter with system data is enough');
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000004', false), '{"ok": true, "publishedAt": null}'::jsonb, 'switching off clears published_at');
reset role;
select is(
  (select published_at from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000004'),
  null, 'published_at is null after switching off'
);

-- T1: publish, then publish again keeps the first time; revision untouched.
select pg_temp.end_request();
update public.tournament_rules set sections = pg_temp.doc()
where tournament_id = 'e8100000-0000-4000-8000-000000000001';
create temporary table rules_revision_before on commit drop as
  select revision, content_updated_at from public.tournament_rules
  where tournament_id = 'e8100000-0000-4000-8000-000000000001';

select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000001', true) ->> 'ok', 'true', 'the owner makes T1''s rules public');
reset role;
select pg_temp.end_request();
set session_replication_role = replica;
update public.tournament_rules set published_at = '2026-01-02T03:04:05Z'
where tournament_id = 'e8100000-0000-4000-8000-000000000001';
set session_replication_role = origin;
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (public.set_rules_public_v1('e8100000-0000-4000-8000-000000000001', true) ->> 'publishedAt')::timestamptz,
  '2026-01-02T03:04:05Z'::timestamptz, 'switching on again keeps the original published_at'
);
reset role;
select is(
  (select pg_catalog.jsonb_build_array(rules.revision = before.revision, rules.content_updated_at = before.content_updated_at)
   from public.tournament_rules as rules, rules_revision_before as before
   where rules.tournament_id = 'e8100000-0000-4000-8000-000000000001'),
  '[true, true]'::jsonb, 'the public switch changes neither revision nor content_updated_at'
);

-- T3 (other owner) makes its own rules public for the cross check.
select pg_temp.begin_request('e8000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000003', true) ->> 'ok', 'true', 'the other owner makes T3''s rules public');
select is(public.set_rules_public_v1('e8100000-0000-4000-8000-000000000001', false), '{"ok": false, "code": "not_found"}'::jsonb, 'the other owner cannot switch T1 off');
reset role;

-- ---------------------------------------------------------------------------
-- 7. get_public_rules_v1
-- ---------------------------------------------------------------------------
select pg_temp.end_request();
set local role anon;
insert into public_rules_out values
  ('null', 'anon', public.get_public_rules_v1(null)),
  ('bad format', 'anon', public.get_public_rules_v1('rules14 draft')),
  ('uppercase', 'anon', public.get_public_rules_v1('RULES14-DRAFT')),
  ('length 65', 'anon', public.get_public_rules_v1(pg_catalog.repeat('a', 65))),
  ('too short', 'anon', public.get_public_rules_v1('abc')),
  ('unknown', 'anon', public.get_public_rules_v1('rules14-nobody')),
  ('not public', 'anon', public.get_public_rules_v1('rules14-empty')),
  ('no rules row', 'anon', public.get_public_rules_v1('rules14-live')),
  ('all visible', 'anon', public.get_public_rules_v1('rules14-draft')),
  ('other slug', 'anon', public.get_public_rules_v1('rules14-other'));
-- RLS is not widened: public rules do not open the unpublished tournament to
-- anon. Since M18c (#181 S3) anon cannot read the child tables at all; the
-- public board and tournament RPCs return nothing for this tournament.
select throws_ok(
  pg_catalog.format('select pg_catalog.count(*) from public.%I where tournament_id = %L',
    table_name, 'e8100000-0000-4000-8000-000000000001'),
  '42501', null, 'with public rules, anon still cannot read ' || table_name || ' (M18c)')
from pg_catalog.unnest(array['teams', 'divisions', 'stages', 'event_days']) as table_name;
select is(
  -- M16b (#173): anon reads a tournament row only through the exact-code RPC.
  (select pg_catalog.count(*)::integer from public.get_public_tournament_v1('rules14-draft')),
  0, 'with public rules, the exact-code tournament RPC still returns nothing for the unpublished tournament'
);
select is(public.get_public_board_v1('rules14-draft'), null,
  'with public rules, the board RPC still returns nothing for the unpublished tournament (M18a)');
select throws_ok(
  $$select pg_catalog.count(*) from public.tournaments where id = 'e8100000-0000-4000-8000-000000000001'$$,
  '42501', null, 'anon cannot count tournaments rows directly (M16b, #173)'
);
reset role;

select pg_temp.begin_request('e8000000-0000-4000-8000-000000000002');
set local role authenticated;
insert into public_rules_out values
  ('all visible (other user)', 'authenticated', public.get_public_rules_v1('rules14-draft')),
  ('not public (other user)', 'authenticated', public.get_public_rules_v1('rules14-empty'));
select is(
  (select pg_catalog.count(*)::integer from public.teams where tournament_id = 'e8100000-0000-4000-8000-000000000001')
  + (select pg_catalog.count(*)::integer from public.divisions where tournament_id = 'e8100000-0000-4000-8000-000000000001')
  + (select pg_catalog.count(*)::integer from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000001'),
  0, 'another signed-in user also reads 0 rows of them'
);
reset role;
select pg_temp.end_request();

select is(
  (select pg_catalog.count(*)::integer from public_rules_out
   where label in ('null', 'bad format', 'uppercase', 'length 65', 'too short', 'unknown', 'not public', 'no rules row', 'not public (other user)')
     and result is null),
  9, 'malformed, unknown, not public and no-rules slugs all return null'
);
select is(
  (select result from public_rules_out where label = 'all visible (other user)'),
  (select result from public_rules_out where label = 'all visible'),
  'another signed-in user gets exactly what anon gets'
);

select is(
  (select pg_catalog.array_agg(path order by path) from (
     select distinct pg_temp.key_paths(result) as path from public_rules_out where label = 'all visible'
   ) as paths),
  (select pg_catalog.array_agg(path order by path) from pg_catalog.unnest(array[
    'awardRule', 'awardRule[]', 'awardRule[].minTeams', 'awardRule[].places',
    'divisions', 'divisions[]', 'divisions[].days', 'divisions[].days[]', 'divisions[].days[].date',
    'divisions[].days[].windows', 'divisions[].days[].windows[]', 'divisions[].days[].windows[].end',
    'divisions[].days[].windows[].start', 'divisions[].name', 'divisions[].order', 'divisions[].playFormat',
    'divisions[].playFormatCustom', 'divisions[].stages', 'divisions[].stages[]', 'divisions[].stages[].config',
    'divisions[].stages[].config.advanceCount', 'divisions[].stages[].config.format',
    'divisions[].stages[].config.grandFinal', 'divisions[].stages[].config.groupCount',
    'divisions[].stages[].config.pointsToWin', 'divisions[].stages[].config.roundCount',
    'divisions[].stages[].config.time', 'divisions[].stages[].config.time.bufferMinutes',
    'divisions[].stages[].config.time.endsLimit', 'divisions[].stages[].config.time.minutes',
    'divisions[].stages[].config.time.minutesPerEnd', 'divisions[].stages[].config.time.mode',
    'divisions[].stages[].name', 'divisions[].stages[].stageOrder', 'divisions[].targetDistanceMax',
    'divisions[].targetDistanceMin', 'divisions[].teamCap',
    'eventDays', 'eventDays[]', 'eventDays[].date', 'eventDays[].endMinute', 'eventDays[].startMinute',
    'published',
    'registration', 'registration.contacts', 'registration.contacts[]', 'registration.contacts[].email',
    'registration.contacts[].name', 'registration.contacts[].phone', 'registration.deadline',
    'registration.entryFee', 'registration.url',
    'rules', 'rules.sections', 'rules.sections[]', 'rules.sections[].body', 'rules.sections[].key',
    'rules.sections[].title', 'rules.updatedAt',
    'tournament', 'tournament.code', 'tournament.name', 'tournament.units', 'tournament.units.coHost',
    'tournament.units.coHost[]', 'tournament.units.executor', 'tournament.units.executor[]',
    'tournament.units.host', 'tournament.units.host[]', 'tournament.units.sponsor',
    'tournament.units.sponsor[]', 'tournament.units.supervisor', 'tournament.units.supervisor[]',
    'tournament.venue'
  ]) as expected(path)),
  'every key path of the full output (down to config.time.*) is on the whitelist, and nothing else'
);
select ok(
  (select result::text !~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
   from public_rules_out where label = 'all visible'),
  'the output contains no uuid at all'
);
select ok(
  (select result::text !~ '(Secret Team|Secret Leader|Secret Court|secret break|h2h-ratio|stats-v1|bands-v1|seeded|snake|placementScope|tiebreak|"revision"|owner|rules14-owner|published_at|schedule_revision)'
   from public_rules_out where label = 'all visible'),
  'no team, leader, court, break, ranking/pairing rule, owner or revision leaves the database'
);
select is(
  (select result -> 'tournament' from public_rules_out where label = 'all visible'),
  '{"code": "rules14-draft", "name": "Rules Draft Renamed", "venue": "Hall One", "units": {"host": ["主辦協會"], "supervisor": ["指導單位"], "coHost": ["協辦單位"], "sponsor": ["贊助公司"], "executor": ["承辦單位"]}}'::jsonb,
  'tournament: code, name, venue and every unit category'
);
select is(
  (select result -> 'registration' from public_rules_out where label = 'all visible'),
  ('{"deadline": "2026-11-20", "url": "https://example.com/' || pg_catalog.repeat('a', 480) || '", "entryFee": "每隊 1800 元", "contacts": [{"name": "風松君", "phone": "02-1234-5678", "email": "wang@example.com"}, {"name": "林", "phone": null, "email": null}, {"name": "陳", "phone": null, "email": null}]}')::jsonb,
  'registration: deadline, url, fee and contacts with named fields'
);
select is(
  (select result -> 'awardRule' from public_rules_out where label = 'all visible'),
  '[{"minTeams": 3, "places": 1}, {"minTeams": 6, "places": 2}, {"minTeams": 10, "places": 2}]'::jsonb,
  'awardRule: the tiers'
);
select is(
  (select result -> 'eventDays' from public_rules_out where label = 'all visible'),
  '[{"date": "2026-11-28", "startMinute": 510, "endMinute": 1080}, {"date": "2026-11-29", "startMinute": 480, "endMinute": 1020}]'::jsonb,
  'eventDays: date and venue hours only (no breaks, no ids)'
);
select is(
  (select result -> 'divisions' from public_rules_out where label = 'all visible'),
  '[{"order": 1, "name": "Open Division", "teamCap": 32, "playFormat": "triples", "playFormatCustom": null, "targetDistanceMin": 6, "targetDistanceMax": 10,
     "days": [{"date": "2026-11-28", "windows": [{"start": 510, "end": 1080}]}],
     "stages": [{"stageOrder": 1, "name": "Group Stage", "config": {"format": "round_robin", "pointsToWin": 13, "time": {"mode": "ends", "minutes": 45, "endsLimit": 8, "minutesPerEnd": 6, "bufferMinutes": 10}, "groupCount": 2, "roundCount": 3, "advanceCount": null, "grandFinal": "reset"}}]},
    {"order": 2, "name": "Women Division", "teamCap": 8, "playFormat": "custom", "playFormatCustom": "二十個字二十個字二十個字二十個字二十個字", "targetDistanceMin": 7, "targetDistanceMax": 7,
     "days": [{"date": "2026-11-28", "windows": [{"start": 780, "end": 1020}]}, {"date": "2026-11-29", "windows": [{"start": 480, "end": 1020}]}],
     "stages": []}]'::jsonb,
  'divisions: order, name, details, days with windows (null = venue time) and whitelisted stage configs'
);
select is(
  (select pg_catalog.jsonb_path_query_array(result, '$.rules.sections[*].key') from public_rules_out where label = 'all visible'),
  '["purpose", "organizers", "coHosts", "dates", "times", "venue", "eligibility", "registration", "competition", "regulations", "penalties", "appeals", "awards", "supplementary", "custom:0000abcd"]'::jsonb,
  'rules.sections: every visible chapter in document order'
);
select is(
  (select pg_catalog.jsonb_build_array(result -> 'rules' -> 'sections' -> 0, result -> 'rules' -> 'sections' -> 14, result -> 'published')
   from public_rules_out where label = 'all visible'),
  '[{"key": "purpose", "title": null, "body": "body of purpose"}, {"key": "custom:0000abcd", "title": "附件：同意書", "body": "body of custom"}, false]'::jsonb,
  'a built-in chapter without its own title has title null; published is is_public (false)'
);
select is(
  (select (result -> 'rules' ->> 'updatedAt')::timestamptz from public_rules_out where label = 'all visible'),
  (select content_updated_at from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000001'),
  'rules.updatedAt is content_updated_at'
);

-- Cross check: each slug only reaches its own tournament.
select ok(
  (select result::text !~ '(Other Div|Other Stage|Other Hall|other purpose|2026-12-05)' from public_rules_out where label = 'all visible')
  and (select result::text !~ '(Open Division|Women Division|Group Stage|Hall One|body of|2026-11-28)' from public_rules_out where label = 'other slug'),
  'slug A never returns B''s divisions, stages, days or text, and the other way round'
);
select is(
  (select result -> 'divisions' -> 0 -> 'stages' -> 0 ->> 'name' from public_rules_out where label = 'other slug'),
  'Other Stage', 'slug B returns its own stage'
);

-- Hiding chapters: each hidden chapter takes its data and its text with it.
create function pg_temp.with_hidden(p_label text, p_hidden text[], p_sections jsonb default null)
returns void language plpgsql as $$
begin
  update public.tournament_rules set sections = coalesce(p_sections, pg_temp.doc(p_hidden))
  where tournament_id = 'e8100000-0000-4000-8000-000000000001';
  set local role anon;
  insert into public_rules_out values (p_label, 'anon', public.get_public_rules_v1('rules14-draft'));
  reset role;
  -- The same call as a signed-in non-owner must give exactly the same JSON.
  perform pg_temp.begin_request('e8000000-0000-4000-8000-000000000002');
  set local role authenticated;
  insert into public_rules_out values (p_label || ' (other user)', 'authenticated', public.get_public_rules_v1('rules14-draft'));
  reset role;
  perform pg_temp.end_request();
end;
$$;

select pg_temp.with_hidden('hide registration', array['registration']);
select pg_temp.with_hidden('hide awards', array['awards']);
select pg_temp.with_hidden('hide organizers', array['organizers']);
select pg_temp.with_hidden('hide coHosts', array['coHosts']);
select pg_temp.with_hidden('hide organizers coHosts', array['organizers', 'coHosts']);
select pg_temp.with_hidden('hide venue', array['venue']);
select pg_temp.with_hidden('hide dates', array['dates']);
select pg_temp.with_hidden('hide dates times', array['dates', 'times']);
select pg_temp.with_hidden('hide eligibility', array['eligibility']);
select pg_temp.with_hidden('hide competition', array['competition']);
select pg_temp.with_hidden('hide division chapters', array['dates', 'times', 'eligibility', 'competition']);
select pg_temp.with_hidden('hide custom', array['custom:0000abcd']);
-- Stored document missing most built-ins: absent = never edited = visible.
select pg_temp.with_hidden('sparse document', null,
  '{"version":1,"sections":[{"key":"custom:0000abcd","hidden":false,"title":"附件：同意書","body":"x"},{"key":"times","hidden":true,"body":"hidden times"}]}');

select is(
  (select pg_catalog.count(*)::integer
   from public_rules_out as anon_row
   join public_rules_out as user_row on user_row.label = anon_row.label || ' (other user)'
   where anon_row.caller = 'anon' and user_row.caller = 'authenticated'
     and (anon_row.label like 'hide %' or anon_row.label = 'sparse document')
     and anon_row.result is not distinct from user_row.result
     and anon_row.result is not null),
  13, 'every hidden-chapter combination gives the authenticated non-owner exactly the anon JSON (13 of 13)'
);
select is((select result -> 'registration' from public_rules_out where label = 'hide registration'), 'null'::jsonb,
  'registration hidden: registration is null');
select is((select result -> 'awardRule' from public_rules_out where label = 'hide awards'), 'null'::jsonb,
  'awards hidden: awardRule is null');
select is((select result -> 'tournament' -> 'units' from public_rules_out where label = 'hide organizers'),
  '{"coHost": ["協辦單位"], "sponsor": ["贊助公司"]}'::jsonb,
  'organizers hidden: supervisor, host and executor disappear');
select is((select result -> 'tournament' -> 'units' from public_rules_out where label = 'hide coHosts'),
  '{"host": ["主辦協會"], "supervisor": ["指導單位"], "executor": ["承辦單位"]}'::jsonb,
  'coHosts hidden: coHost and sponsor disappear');
select is((select result -> 'tournament' -> 'units' from public_rules_out where label = 'hide organizers coHosts'),
  '{}'::jsonb, 'both hidden: no unit at all');
select is((select result -> 'tournament' -> 'venue' from public_rules_out where label = 'hide venue'), 'null'::jsonb,
  'venue hidden: no venue');
select is(
  (select pg_catalog.jsonb_build_array(result -> 'eventDays' is not null and result -> 'eventDays' <> 'null'::jsonb,
     result -> 'divisions' -> 0 ? 'days')
   from public_rules_out where label = 'hide dates'),
  '[true, true]'::jsonb, 'dates hidden but times visible: eventDays and days stay'
);
select is(
  (select pg_catalog.jsonb_build_array(result -> 'eventDays', result -> 'divisions' -> 0 ? 'days', result -> 'divisions' -> 1 ? 'days')
   from public_rules_out where label = 'hide dates times'),
  '[null, false, false]'::jsonb, 'dates and times hidden: no eventDays, no division days'
);
select is(
  (select pg_catalog.jsonb_build_array(
     result -> 'divisions' -> 1 ?| array['teamCap', 'playFormat', 'playFormatCustom', 'targetDistanceMin', 'targetDistanceMax'],
     result::text ~ '(混合|二十個字)')
   from public_rules_out where label = 'hide eligibility'),
  '[false, false]'::jsonb, 'eligibility hidden: no cap, format, custom text or distance'
);
select is(
  (select pg_catalog.jsonb_build_array(result -> 'divisions' -> 0 ? 'stages', result::text ~ 'Group Stage')
   from public_rules_out where label = 'hide competition'),
  '[false, false]'::jsonb, 'competition hidden: no stages'
);
select is((select result -> 'divisions' from public_rules_out where label = 'hide division chapters'), 'null'::jsonb,
  'dates, times, eligibility and competition hidden: divisions is null');
select is(
  (select pg_catalog.count(*)::integer from public_rules_out as output,
     pg_catalog.unnest(array['registration', 'awards', 'organizers', 'coHosts', 'venue', 'dates', 'eligibility', 'competition', 'custom']) as hidden(key)
   where output.label = case hidden.key
       when 'organizers' then 'hide organizers' when 'coHosts' then 'hide coHosts'
       when 'custom' then 'hide custom' else 'hide ' || hidden.key end
     and output.result::text ~ ('body of ' || hidden.key)),
  0, 'a hidden chapter''s text never appears'
);
select is(
  (select pg_catalog.jsonb_path_query_array(result, '$.rules.sections[*].key') from public_rules_out where label = 'hide dates times'),
  '["purpose", "organizers", "coHosts", "venue", "eligibility", "registration", "competition", "regulations", "penalties", "appeals", "awards", "supplementary", "custom:0000abcd"]'::jsonb,
  'hidden chapters are absent from rules.sections'
);
-- Same order as fillBuiltins in src/lib/rules/model.ts (pinned in model.test.ts).
select is(
  (select pg_catalog.jsonb_path_query_array(result, '$.rules.sections[*].key') from public_rules_out where label = 'sparse document'),
  '["purpose", "organizers", "coHosts", "dates", "custom:0000abcd", "venue", "eligibility", "registration", "competition", "regulations", "penalties", "appeals", "awards", "supplementary"]'::jsonb,
  'built-ins absent from the stored document are visible, each after the nearest earlier built-in'
);
select is(
  (select pg_catalog.jsonb_build_array(result -> 'registration' is not null and result -> 'registration' <> 'null'::jsonb,
     result -> 'eventDays' is not null and result -> 'eventDays' <> 'null'::jsonb, result::text ~ 'hidden times')
   from public_rules_out where label = 'sparse document'),
  '[true, true, false]'::jsonb, 'absent chapters carry their data; the stored hidden chapter''s text stays inside'
);

-- ---------------------------------------------------------------------------
-- 8. Published tournament: publish lock, cancel
-- ---------------------------------------------------------------------------
select pg_temp.end_request();
update public.tournament_rules set sections = pg_temp.doc()
where tournament_id = 'e8100000-0000-4000-8000-000000000001';
set session_replication_role = replica;
update public.tournaments set published_at = pg_catalog.now(), is_public = true
where id = 'e8100000-0000-4000-8000-000000000001';
set session_replication_role = origin;

select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  pg_temp.row_count($q$update public.divisions set team_cap = 24, play_format = 'custom', play_format_custom = '4 人 3 打', target_distance_min = 5, target_distance_max = 9 where id = 'e8200000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'after publication the division details (incl. custom text) can still change'
);
select is(
  pg_temp.row_count($q$update public.divisions set name = 'Open Final' where id = 'e8200000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'after publication the division name can still change'
);
select is(
  pg_temp.row_count($q$update public.tournament_rules set entry_fee = '2000 元' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$),
  1::bigint, 'after publication the rules row can still change'
);
reset role;
-- authenticated has no UPDATE on division_order at all; the guard is what
-- stops privileged paths (an RPC, or postgres here).
select pg_temp.end_request();
select throws_ok(
  $q$update public.divisions set division_order = 5 where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '55000', 'tournament_published', 'after publication division_order is still locked'
);
select throws_ok(
  $q$update public.divisions set team_cap = 30, division_order = 5 where id = 'e8200000-0000-4000-8000-000000000001'$q$,
  '55000', 'tournament_published', 'a detail change bundled with division_order is still locked'
);

select pg_temp.begin_request('e8000000-0000-4000-8000-000000000002');
set local role authenticated;
select is(
  (select pg_catalog.count(*)::integer from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000001'),
  0, 'another user still reads no rules row of a published tournament'
);
select is(
  pg_temp.row_count($q$update public.tournament_rules set entry_fee = 'hijack' where tournament_id = 'e8100000-0000-4000-8000-000000000001'$q$),
  0::bigint, 'and still cannot update it'
);
-- Since M18c (#181 S3) a signed-in non-owner no longer reads other
-- organisers' published rows from the table; the details are public through
-- the exact-code board RPC instead.
select is(
  (select pg_catalog.count(*)::integer from public.divisions where id = 'e8200000-0000-4000-8000-000000000001'),
  0, 'another user reads no division row of a published tournament from the table (M18c)'
);
select is(
  (select (division->>'team_cap')::integer
   from pg_catalog.jsonb_array_elements(public.get_public_board_v1('rules14-draft')->'divisions') as division
   where division->>'id' = 'e8200000-0000-4000-8000-000000000001'),
  24, 'a published tournament''s division details are public like its name (board RPC)'
);
reset role;

select pg_temp.end_request();
set local role anon;
select is(
  public.get_public_rules_v1('rules14-draft') -> 'published', 'true'::jsonb,
  'published is true once the tournament is published'
);
reset role;

select pg_temp.begin_request('e8000000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  public.cancel_tournament('e8100000-0000-4000-8000-000000000001',
    (select schedule_revision from public.tournaments where id = 'e8100000-0000-4000-8000-000000000001'),
    'Rules Draft Renamed') ->> 'ok',
  'true', 'the owner cancels publication'
);
reset role;
select pg_temp.end_request();
set local role anon;
select is(
  pg_catalog.jsonb_build_array(
    public.get_public_rules_v1('rules14-draft') -> 'published',
    public.get_public_rules_v1('rules14-draft') -> 'rules' -> 'sections' -> 0 -> 'key'),
  '[false, "purpose"]'::jsonb,
  'after cancel_tournament the rules are still public, with published false'
);
reset role;

-- ---------------------------------------------------------------------------
-- 9. Deleting a tournament deletes its rules
-- ---------------------------------------------------------------------------
delete from public.tournaments where id = 'e8100000-0000-4000-8000-000000000003';
select is(
  (select pg_catalog.count(*)::integer from public.tournament_rules where tournament_id = 'e8100000-0000-4000-8000-000000000003'),
  0, 'deleting the tournament cascades to its rules row'
);

select * from finish();
rollback;
