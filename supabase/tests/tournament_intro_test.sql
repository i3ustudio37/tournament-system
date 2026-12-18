begin;
select no_plan();

create function pg_temp.l1_id(n integer) returns uuid language sql immutable as $$
  select ('a1573000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.l1_snapshot(event_id uuid) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'event', (select to_jsonb(t) from public.tournaments t where t.id = event_id),
    'intro', (select to_jsonb(i) from public.tournament_intros i where i.tournament_id = event_id),
    'days', (select jsonb_agg(to_jsonb(d) order by day_order) from public.event_days d where d.tournament_id = event_id))
$$;

insert into auth.users(id) values (pg_temp.l1_id(1)), (pg_temp.l1_id(2));
insert into public.tournaments(id, owner_id, name, public_slug, venue)
select pg_temp.l1_id(i), pg_temp.l1_id(1), '落地頁驗收', 'l1-fixture-' || i, '測試場館'
from generate_series(10, 17) as i;

insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute)
values (pg_temp.l1_id(10), 1, current_date + 20, 540, 1080),
       (pg_temp.l1_id(10), 2, current_date + 27, 540, 1080),
       (pg_temp.l1_id(12), 1, current_date - 30, 540, 1080),
       (pg_temp.l1_id(13), 1, current_date + 20, 540, 1080),
       (pg_temp.l1_id(14), 1, current_date + 20, 540, 1080),
       (pg_temp.l1_id(14), 2, current_date + 27, 540, 1080),
       (pg_temp.l1_id(15), 1, current_date + 20, 540, 1080),
       (pg_temp.l1_id(15), 2, current_date + 27, 540, 1080),
       (pg_temp.l1_id(16), 1, current_date + 20, 540, 1080),
       (pg_temp.l1_id(17), 1, '2026-12-06', 540, 1080),
       (pg_temp.l1_id(17), 2, '2026-12-13', 540, 1080);

insert into public.tournament_intros(tournament_id, enabled, hide_at)
values (pg_temp.l1_id(15), true, private.tournament_intro_hide_at_v1(pg_temp.l1_id(15))),
       (pg_temp.l1_id(17), true, private.tournament_intro_hide_at_v1(pg_temp.l1_id(17)));
insert into public.tournament_rules(tournament_id, contacts, entry_fee, registration_url)
values (pg_temp.l1_id(10), '[{"name":"聯絡人","phone":"0912-345-678","email":"l1@example.test"}]',
        '每隊 1500 元', 'https://example.test/signup');
update public.tournaments set units = '{"host":["主辦"],"executor":["承辦"]}' where id = pg_temp.l1_id(10);
insert into public.divisions(tournament_id, name, division_order)
values (pg_temp.l1_id(10), '全齡組', 2), (pg_temp.l1_id(10), '公開組', 1);

select is((select "public" from private.tournament_intro_state_v1(pg_temp.l1_id(17), '2026-12-20 23:59:59+08')),
  true, 'last day 12/13 remains public at 12/20 23:59:59 Taipei');
select is((select "public" from private.tournament_intro_state_v1(pg_temp.l1_id(17), '2026-12-21 00:00:00+08')),
  false, 'last day 12/13 hides at 12/21 midnight Taipei');

create temporary table l1_phase_cases as
select * from jsonb_to_recordset($phase_cases$
[
  {"id":1,"opensAt":null,"closesAt":null,"immediately":false,"now":"2026-12-01T08:30:00+08:00","phase":"none"},
  {"id":2,"opensAt":null,"closesAt":"2026-12-02T18:30:00+08:00","immediately":false,"now":"2026-12-01T08:30:00+08:00","phase":"none"},
  {"id":3,"opensAt":"2026-12-01T08:30:00+08:00","closesAt":null,"immediately":false,"now":"2026-12-01T08:30:00+08:00","phase":"none"},
  {"id":4,"opensAt":"2026-12-01T08:30:00+08:00","closesAt":"2026-12-02T18:30:00+08:00","immediately":false,"now":"2026-12-01T08:29:59+08:00","phase":"upcoming"},
  {"id":5,"opensAt":"2026-12-01T08:30:00+08:00","closesAt":"2026-12-02T18:30:00+08:00","immediately":false,"now":"2026-12-01T08:30:00+08:00","phase":"open"},
  {"id":6,"opensAt":"2026-12-01T08:30:00+08:00","closesAt":"2026-12-02T18:30:00+08:00","immediately":false,"now":"2026-12-02T18:30:00+08:00","phase":"open"},
  {"id":7,"opensAt":"2026-12-01T08:30:00+08:00","closesAt":"2026-12-02T18:30:00+08:00","immediately":false,"now":"2026-12-02T18:30:59+08:00","phase":"open"},
  {"id":8,"opensAt":"2026-12-01T08:30:00+08:00","closesAt":"2026-12-02T18:30:00+08:00","immediately":false,"now":"2026-12-02T18:31:00+08:00","phase":"closed"},
  {"id":9,"opensAt":"2026-12-31T23:59:00+08:00","closesAt":"2027-01-01T00:00:00+08:00","immediately":false,"now":"2027-01-01T00:00:59+08:00","phase":"open"},
  {"id":10,"opensAt":null,"closesAt":"2027-01-01T00:00:00+08:00","immediately":true,"now":"2026-11-30T00:00:00+08:00","phase":"open"},
  {"id":11,"opensAt":null,"closesAt":"2027-01-01T00:00:00+08:00","immediately":true,"now":"2027-01-01T00:01:00+08:00","phase":"closed"},
  {"id":12,"opensAt":null,"closesAt":null,"immediately":true,"now":"2027-01-01T00:01:00+08:00","phase":"none"}
]
$phase_cases$::jsonb) as c(id integer, "opensAt" timestamptz, "closesAt" timestamptz,
  immediately boolean, now timestamptz, phase text);

insert into public.tournaments(id, owner_id, name, public_slug)
select pg_temp.l1_id(100 + id), pg_temp.l1_id(1), 'Phase fixture', 'l1-phase-' || id from l1_phase_cases;
insert into public.tournament_rules(tournament_id, registration_opens_at, registration_opens_immediately, registration_closes_at)
select pg_temp.l1_id(100 + id), "opensAt", immediately, "closesAt" from l1_phase_cases;
insert into public.tournament_intros(tournament_id, enabled, hide_at)
select pg_temp.l1_id(100 + id), true, '2027-02-01 00:00:00+08' from l1_phase_cases;
select is(v.phase, c.phase, 'numbered phase case ' || c.id)
from l1_phase_cases c cross join lateral private.tournament_intro_state_v1(pg_temp.l1_id(100 + c.id), c.now) v order by c.id;
select ok(bool_and(v.registration_open = (v."public" and v.phase = 'open')), 'registration_open is public AND open')
from l1_phase_cases c cross join lateral private.tournament_intro_state_v1(pg_temp.l1_id(100 + c.id), c.now) v;

set local role anon;
select is(public.get_public_tournament_intro_v1('l1-unknown-slug'), null::jsonb, 'unknown slug is null');
select is(public.get_public_tournament_intro_v1('L1-FIXTURE-10'), null::jsonb, 'uppercase is rejected at RPC');
select is(public.get_public_tournament_intro_v1('l1%_fixture'), null::jsonb, 'wildcards are rejected at RPC');
select is(public.get_public_tournament_intro_v1('l1-fixture-10'), null::jsonb, 'hidden intro and unpublished is null');
select throws_ok($$select * from public.tournament_intros$$, '42501', null, 'anon cannot select intro table');
select throws_ok($$select public.set_tournament_intro_public_v1(pg_temp.l1_id(10), 0, true)$$,
  '42501', null, 'anon cannot call the switch');
select throws_ok($$select public.get_tournament_intro_preview_v1(pg_temp.l1_id(10))$$,
  '42501', null, 'anon cannot call preview');
reset role;

create temporary table l1_schedule_before as select schedule_revision from public.tournaments where id = pg_temp.l1_id(10);
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.l1_id(1)::text, true);
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(11),0,true)->>'code', 'no_event_days', 'publishing requires one day');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(12),0,true)->>'code', 'hide_at_passed', 'cannot enable an expired last day');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),null,true)->>'code', 'invalid_payload', 'null revision rejected');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),-1,true)->>'code', 'invalid_payload', 'negative revision rejected');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),0,null)->>'code', 'invalid_payload', 'null switch rejected');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),0,true)->>'revision', '1', 'first publish uses revision 0');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),0,false)->>'code', 'stale', 'old intro revision is rejected');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(14),0,true)->>'revision', '1', 'second fixture is independently public');
reset role;
select is(t.schedule_revision, b.schedule_revision, 'intro toggles do not affect schedule revision')
from public.tournaments t cross join l1_schedule_before b where t.id = pg_temp.l1_id(10);
set local role authenticated;
select lives_ok($$insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute)
  values (pg_temp.l1_id(10),3,current_date+30,540,1080)$$, 'owner directly inserts a day');
select is((select hide_at from public.tournament_intros where tournament_id = pg_temp.l1_id(10)),
  (current_date + 38)::timestamp at time zone 'Asia/Taipei', 'direct owner write moves hide_at in Taipei');
select is((select revision from public.tournament_intros where tournament_id = pg_temp.l1_id(10)), 1, 'day change preserves intro revision');
reset role;

create temporary table l1_before as select pg_temp.l1_snapshot(pg_temp.l1_id(10)) as snapshot;
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.l1_id(2)::text, true);
select throws_ok($$insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute)
 values (pg_temp.l1_id(10),4,current_date+32,540,1080)$$, '42501', null, 'non-owner cannot directly insert');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),1,false),
 public.set_tournament_intro_public_v1(pg_temp.l1_id(99),1,false), 'non-owner switch and missing id are indistinguishable');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),1,false)->>'code','not_owner','non-owner gets not_owner');
select is((select count(*) from public.tournament_intros), 0::bigint, 'non-owner sees no rows through RLS');
reset role;
select is(pg_temp.l1_snapshot(pg_temp.l1_id(10)), snapshot, 'non-owner attempts change neither event, days nor hide_at') from l1_before;

select ok(not has_column_privilege('service_role','public.event_days','day_date','INSERT'), 'existing service_role day INSERT ACL is denied');
select ok(not has_table_privilege('service_role','public.tournaments','DELETE'), 'existing service_role tournament DELETE ACL is denied');
set local role service_role;
select throws_ok($$insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute)
 values (pg_temp.l1_id(10),4,current_date+32,540,1080)$$, '42501', null, 'service_role cannot directly insert a day');
select throws_ok($$delete from public.tournaments where id = pg_temp.l1_id(10)$$,
 '42501', null, 'service_role cannot delete a tournament');
reset role;
select is(pg_temp.l1_snapshot(pg_temp.l1_id(10)), snapshot, 'service_role leaves event, all days and hide_at intact') from l1_before;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.l1_id(1)::text, true);
select lives_ok($$delete from public.tournaments where id = pg_temp.l1_id(14)$$, 'actual owner can delete two-day intro tournament');
reset role;
select is(pg_temp.l1_snapshot(pg_temp.l1_id(14)), '{"event":null,"intro":null,"days":null}'::jsonb, 'owner delete cascades days and intro');
set local session_replication_role = origin;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
select is(auth.uid(), null::uuid, 'privileged cascade runs without a JWT');
select lives_ok($$delete from public.tournaments where id = pg_temp.l1_id(15)$$, 'postgres can delete another two-day intro tournament');
select is(pg_temp.l1_snapshot(pg_temp.l1_id(15)), '{"event":null,"intro":null,"days":null}'::jsonb, 'postgres delete cascades days and intro');

select is((select count(*) from public.tournament_intros where tournament_id in (pg_temp.l1_id(11),pg_temp.l1_id(12))), 0::bigint,
 'failed publications create no intro row');

set local role anon;
select is(public.get_public_tournament_intro_v1('l1-fixture-10')->>'schedulePublished','false','public intro without scores');
select is(public.get_public_tournament_intro_v1('l1-fixture-10')->'divisionNames','["公開組","全齡組"]'::jsonb,'division order, no ids');
select is((select array_agg(k order by k) from jsonb_object_keys(public.get_public_tournament_intro_v1('l1-fixture-10')) k),
 array['code','content','dates','divisionNames','heroAssetId','hideAt','indexable','name','registration','rulesPublic','schedulePublished','units','venue'],
 'public payload uses exact keys');
select is((select array_agg(k order by k) from jsonb_object_keys(public.get_public_tournament_intro_v1('l1-fixture-10')->'registration') k),
 array['closesAt','contacts','entryFee','open','opensAt','opensImmediately','phase','url'], 'registration payload uses exact keys');
select is(public.get_public_tournament_intro_v1('l1-fixture-10')#>'{registration,contacts,0}',
 '{"name":"聯絡人","phone":"0912-345-678","email":"l1@example.test"}'::jsonb, 'contacts whitelist works while rules are unpublished');
select ok(public.list_public_intro_codes_v1() @> '[{"code":"l1-fixture-10"}]'::jsonb, 'public indexed intro is in sitemap');
reset role;

update public.tournament_rules set sections = '{"version":1,"sections":[{"key":"registration","hidden":true,"body":""}]}'
where tournament_id = pg_temp.l1_id(10);
select is(public.get_public_tournament_intro_v1('l1-fixture-10')#>'{registration,contacts}', '[]'::jsonb, 'Q-L8 hidden chapter suppresses contacts');
select is(public.get_public_tournament_intro_v1('l1-fixture-10')#>>'{registration,entryFee}', '每隊 1500 元', 'Q-L8 retains other registration data');
update public.tournaments set listed_in_directory = false where id = pg_temp.l1_id(10);
select is(public.get_public_tournament_intro_v1('l1-fixture-10')->>'indexable', 'false', 'unlisted public intro is noindex');
select ok(not (public.list_public_intro_codes_v1() @> '[{"code":"l1-fixture-10"}]'::jsonb), 'unlisted intro omitted from sitemap');
update public.tournaments set is_public = true where id = pg_temp.l1_id(10);
select is(public.get_public_tournament_intro_v1('l1-fixture-10')->>'schedulePublished','true','public intro with scores');
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.l1_id(2)::text, true);
select is(public.get_tournament_intro_preview_v1(pg_temp.l1_id(10)), null::jsonb, 'non-owner preview of published tournament is null');
select is(public.get_tournament_intro_preview_v1(pg_temp.l1_id(99)), null::jsonb, 'missing preview has the same result');
select set_config('request.jwt.claim.sub', pg_temp.l1_id(1)::text, true);
select is(public.get_tournament_intro_preview_v1(pg_temp.l1_id(10))->>'registrationHidden','true','owner preview reads same hidden-contact policy');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(10),1,false)->>'revision','2','owner can close intro after scoreboard publication');
reset role;
select is(public.get_public_tournament_intro_v1('l1-fixture-10'), '{"redirect":true,"code":"l1-fixture-10"}'::jsonb, 'hidden intro and published scores is minimal redirect');
update public.tournaments set is_public = false, published_at = now() where id = pg_temp.l1_id(10);
select is(public.get_public_tournament_intro_v1('l1-fixture-10'), null::jsonb, 'published_at alone never redirects');

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.l1_id(1)::text, true);
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(13),0,true)->>'revision','1','enable fixture without rules');
reset role;
select is(public.get_public_tournament_intro_v1('l1-fixture-13')->'registration',
 '{"opensAt":null,"opensImmediately":null,"closesAt":null,"url":null,"entryFee":null,"contacts":[],"phase":"none","open":false}'::jsonb,
 'no rules yields only empty registration data');

update public.event_days set day_date = current_date + 38 where tournament_id = pg_temp.l1_id(13);
select is((select hide_at from public.tournament_intros where tournament_id = pg_temp.l1_id(13)),
 (current_date+46)::timestamp at time zone 'Asia/Taipei', 'reschedule before hide moves hide date');
delete from public.event_days where tournament_id = pg_temp.l1_id(13);
select is((select hide_at from public.tournament_intros where tournament_id = pg_temp.l1_id(13)),
 null::timestamptz, 'deleting the final day clears hide_at');
select is(public.get_public_tournament_intro_v1('l1-fixture-13'),null::jsonb,'intro with all days removed is not public');
update public.tournament_intros set hide_at = current_date - 1 where tournament_id = pg_temp.l1_id(13);
insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute)
values (pg_temp.l1_id(13),1,current_date+40,540,1080);
select is((select hide_at from public.tournament_intros where tournament_id = pg_temp.l1_id(13)),
 (current_date-1)::timestamptz, 'reschedule after hide never republishes');

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.l1_id(1)::text, true);
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(13),1,true)->>'revision','2','explicit enable after expiry republishes');
select is(public.set_tournament_intro_public_v1(pg_temp.l1_id(13),2,true)->>'hideAt',
 to_jsonb((current_date+48)::timestamp at time zone 'Asia/Taipei')#>>'{}','enabling again recalculates hide_at');

insert into public.tournament_rules(tournament_id, registration_deadline) values (pg_temp.l1_id(16),'2026-12-13');
select is((select registration_closes_at from public.tournament_rules where tournament_id = pg_temp.l1_id(16)),
 '2026-12-13 23:59+08'::timestamptz, 'legacy INSERT fills Taipei 23:59');
update public.tournament_rules set registration_deadline = '2026-12-20' where tournament_id = pg_temp.l1_id(16);
select is((select registration_closes_at from public.tournament_rules where tournament_id = pg_temp.l1_id(16)),
 '2026-12-20 23:59+08'::timestamptz, 'legacy UPDATE fills Taipei 23:59');
update public.tournament_rules set registration_closes_at = '2026-12-21 00:30+08' where tournament_id = pg_temp.l1_id(16);
select is((select registration_deadline from public.tournament_rules where tournament_id = pg_temp.l1_id(16)),
 date '2026-12-21', 'new UPDATE uses the Taipei day across a UTC date boundary');
update public.tournament_rules set registration_opens_at = '2026-12-01 08:30+08' where tournament_id = pg_temp.l1_id(16);
select is((select revision from public.tournament_rules where tournament_id = pg_temp.l1_id(16)), 3::bigint, 'editing only opens_at bumps revision');
update public.tournament_rules set registration_opens_at = '2026-12-01 09:00+08' where tournament_id = pg_temp.l1_id(16);
select is((select revision from public.tournament_rules where tournament_id = pg_temp.l1_id(16)), 4::bigint, 'same-day minute edit bumps revision');
select is_empty($$update public.tournament_rules set registration_opens_at = '2026-12-01 09:30+08'
 where tournament_id = pg_temp.l1_id(16) and revision = 3 returning revision$$, 'old revision CAS updates zero rows');
update public.tournament_rules set registration_closes_at = '2026-12-24 18:30+08', registration_deadline = '2026-12-25'
where tournament_id = pg_temp.l1_id(16);
select is((select registration_deadline from public.tournament_rules where tournament_id = pg_temp.l1_id(16)),
 date '2026-12-24', 'new close timestamp wins over contradictory legacy date');
update public.tournament_rules set registration_closes_at = null, registration_opens_at = null where tournament_id = pg_temp.l1_id(16);
select ok(registration_deadline is null and registration_closes_at is null, 'clearing close clears both columns')
from public.tournament_rules where tournament_id = pg_temp.l1_id(16);
select throws_ok($$update public.tournament_rules set registration_deadline = 'infinity' where tournament_id = pg_temp.l1_id(16)$$,
 '23514', null, 'infinite legacy date rejected');
select throws_ok($$update public.tournament_rules set registration_opens_at = 'infinity' where tournament_id = pg_temp.l1_id(16)$$,
 '23514', null, 'infinite opening rejected');
select throws_ok($$update public.tournament_rules set registration_closes_at = '2101-01-01 00:00+08' where tournament_id = pg_temp.l1_id(16)$$,
 '23514', null, 'Taipei date above maximum rejected');
select throws_ok($$update public.tournament_rules set registration_opens_at = '1999-12-31 23:59+08' where tournament_id = pg_temp.l1_id(16)$$,
 '23514', null, 'Taipei date below minimum rejected');
select throws_ok($$update public.tournament_rules set registration_closes_at = '2026-12-01 09:00:00.0001+08'
 where tournament_id = pg_temp.l1_id(16)$$,'23514', null, 'microseconds rejected');
select throws_ok($$update public.tournament_rules set registration_opens_at = '2026-12-01 09:00:01+08'
 where tournament_id = pg_temp.l1_id(16)$$,'23514', null, 'seconds rejected');
select throws_ok($$update public.tournament_rules set registration_opens_at = '2026-12-01 09:00+08', registration_opens_immediately = true
 where tournament_id = pg_temp.l1_id(16)$$,'23514', null, 'immediate and opening are mutually exclusive');
select throws_ok($$update public.tournament_rules set registration_opens_at = '2026-12-01 09:00+08',
 registration_closes_at = '2026-12-01 08:59+08' where tournament_id = pg_temp.l1_id(16)$$,'23514', null, 'opening cannot follow closing');
select lives_ok($$update public.tournament_rules set registration_opens_at = '2000-01-01 00:00+08',
 registration_closes_at = '2100-12-31 23:59+08' where tournament_id = pg_temp.l1_id(16)$$,'Taipei range includes both endpoints');
reset role;

select is(relacl::text,'{postgres=arwdDxtm/postgres,authenticated=r/postgres}','intro relacl allows only authenticated select')
from pg_class where oid = 'public.tournament_intros'::regclass;
select ok(relrowsecurity, 'intro RLS is enabled') from pg_class where oid = 'public.tournament_intros'::regclass;
with roles(role_name) as (values ('anon'),('authenticated'),('service_role'))
select ok(not has_table_privilege(role_name,'public.tournament_intros','INSERT,UPDATE,DELETE'),role_name || ' has no direct intro writes') from roles;

set local role anon;
select throws_ok($$insert into public.tournament_intros(tournament_id) values (pg_temp.l1_id(16))$$,'42501',null,'anon direct intro INSERT');
select throws_ok($$update public.tournament_intros set enabled = false$$,'42501',null,'anon direct intro UPDATE');
select throws_ok($$delete from public.tournament_intros$$,'42501',null,'anon direct intro DELETE');
set local role authenticated;
select throws_ok($$insert into public.tournament_intros(tournament_id) values (pg_temp.l1_id(16))$$,'42501',null,'owner direct intro INSERT');
select throws_ok($$update public.tournament_intros set enabled = false$$,'42501',null,'owner direct intro UPDATE');
select throws_ok($$delete from public.tournament_intros$$,'42501',null,'owner direct intro DELETE');
set local role service_role;
select throws_ok($$insert into public.tournament_intros(tournament_id) values (pg_temp.l1_id(16))$$,'42501',null,'service_role direct intro INSERT');
select throws_ok($$update public.tournament_intros set enabled = false$$,'42501',null,'service_role direct intro UPDATE');
select throws_ok($$delete from public.tournament_intros$$,'42501',null,'service_role direct intro DELETE');
reset role;

with expected(sig, definer, volatility, extra_grants) as (values
 ('private.tournament_intro_hide_at_v1(uuid)',false,'s',array[]::text[]),
 ('private.tournament_intro_event_days_touch()',true,'v',array[]::text[]),
 ('private.tournament_intro_state_v1(uuid,timestamptz)',false,'s',array[]::text[]),
 ('private.tournament_intro_payload_v1(uuid,timestamptz)',false,'s',array[]::text[]),
 ('public.set_tournament_intro_public_v1(uuid,integer,boolean)',true,'v',array['authenticated']),
 ('public.get_tournament_intro_preview_v1(uuid)',true,'s',array['authenticated']),
 ('public.get_public_tournament_intro_v1(text)',true,'s',array['anon','authenticated']),
 ('public.list_public_intro_codes_v1()',true,'s',array['anon']))
select ok(p.prosecdef = definer and p.provolatile::text = volatility and p.proconfig = array['search_path=""']
 and p.proowner = 'postgres'::regrole and p.pronargdefaults = 0
 and (select coalesce(array_agg(case when acl.grantee = 0 then 'PUBLIC' else acl.grantee::regrole::text end
   order by acl.grantee::regrole::text), array[]::text[])
      from aclexplode(p.proacl) acl where acl.grantee <> p.proowner) = extra_grants,
 sig || ' owner, definer, stable/volatile, search_path, defaults and exact ACL')
from expected join pg_proc p on p.oid = sig::regprocedure;

select * from finish();
rollback;
