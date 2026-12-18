begin;
select no_plan();

select ok(p.prosecdef and p.provolatile = 'v' and pg_get_userbyid(p.proowner) = 'postgres'
    and p.proconfig = array['search_path=""'],
  p.proname || ': SECURITY DEFINER, volatile, owner postgres, empty search_path')
from pg_proc p where p.oid in (
  'public.create_tournament_quick_v1(jsonb)'::regprocedure,
  'public.set_division_quick_setup_applied_v1(uuid,uuid)'::regprocedure
) order by p.proname;

select is(
  (select array_agg(a.grantor::regrole::text || ':' || a.grantee::regrole::text || ':' || a.privilege_type || ':' || a.is_grantable
      order by a.grantee::regrole::text)
   from aclexplode(p.proacl) a),
  array['postgres:authenticated:EXECUTE:false','postgres:postgres:EXECUTE:false'],
  p.proname || ': exact EXECUTE ACL')
from pg_proc p where p.oid in (
  'public.create_tournament_quick_v1(jsonb)'::regprocedure,
  'public.set_division_quick_setup_applied_v1(uuid,uuid)'::regprocedure
) order by p.proname;

select is((select count(*) from pg_proc where pronamespace = 'public'::regnamespace
  and proname = 'set_division_quick_setup_applied_v1'), 1::bigint, 'the applied RPC has no overload accepting a team count');

select ok(relrowsecurity and pg_get_userbyid(relowner) = 'postgres', 'table RLS is enabled and owner is postgres')
from pg_class where oid = 'public.division_quick_setup'::regclass;
select is(relacl::text[], array['postgres=arwdDxtm/postgres','authenticated=r/postgres'],
  'exact table ACL including the owner and authenticated')
from pg_class where oid = 'public.division_quick_setup'::regclass;
select is((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'division_quick_setup_tournament_idx'),
  'CREATE INDEX division_quick_setup_tournament_idx ON public.division_quick_setup USING btree (tournament_id, division_id)',
  'owner read lookup index');
select is((select count(*) from pg_trigger
           where tgrelid = 'public.division_quick_setup'::regclass and not tgisinternal),
  0::bigint, 'no user-defined triggers on the metadata table');

set local role anon;
select throws_ok($$select * from public.division_quick_setup$$, '42501', null, 'anon cannot read metadata');
select throws_ok($$select public.create_tournament_quick_v1(null)$$, '42501', null, 'anon cannot create');
select throws_ok($$select public.set_division_quick_setup_applied_v1(null,null)$$, '42501', null, 'anon cannot mark applied');
reset role;

set local role service_role;
select throws_ok($$select * from public.division_quick_setup$$, '42501', null, 'service_role cannot read metadata');
select throws_ok($$truncate public.division_quick_setup$$, '42501', null, 'service_role cannot truncate metadata');
select throws_ok($$select public.create_tournament_quick_v1(null)$$, '42501', null, 'service_role cannot create');
select throws_ok($$select public.set_division_quick_setup_applied_v1(null,null)$$, '42501', null, 'service_role cannot mark applied');
reset role;

create function pg_temp.user_id(n integer) returns uuid language sql immutable as $$
  select ('c0d50001-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.t(n integer) returns uuid language sql immutable as $$
  select ('c0d50002-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.d(n integer) returns uuid language sql immutable as $$
  select ('c0d50003-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.rev(id uuid) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where tournaments.id = rev.id;
$$;

insert into auth.users (id) values (pg_temp.user_id(1)), (pg_temp.user_id(2));
insert into public.tournaments (id, owner_id, name, public_slug) values
  (pg_temp.t(1), pg_temp.user_id(1), 'S05 Metadata', 's05-metadata-own'),
  (pg_temp.t(2), pg_temp.user_id(1), 'S05 Other Event', 's05-metadata-other-event'),
  (pg_temp.t(3), pg_temp.user_id(2), 'S05 Other Owner', 's05-metadata-other-owner');
insert into public.divisions (id, tournament_id, name, division_order) values
  (pg_temp.d(1), pg_temp.t(1), '公開組', 1),
  (pg_temp.d(2), pg_temp.t(1), '長青組', 2),
  (pg_temp.d(3), pg_temp.t(2), '青年組', 1),
  (pg_temp.d(4), pg_temp.t(3), '雙人組', 1);
insert into public.teams (tournament_id, division_id, name, team_no) values
  (pg_temp.t(1), pg_temp.d(1), '甲隊', 1), (pg_temp.t(1), pg_temp.d(1), '乙隊', 2),
  (pg_temp.t(2), pg_temp.d(3), '丙隊', 1);
insert into public.division_quick_setup (division_id, tournament_id, template_id, estimated_team_count) values
  (pg_temp.d(1), pg_temp.t(1), 'groups-double-elim-final', 16),
  (pg_temp.d(3), pg_temp.t(2), 'groups-round-robin-final', null),
  (pg_temp.d(4), pg_temp.t(3), null, 6);
update public.tournaments set is_public = true, published_at = now() where id = pg_temp.t(2);

select throws_ok(
  $$insert into public.division_quick_setup (division_id,tournament_id) values (pg_temp.d(2),pg_temp.t(2))$$,
  '23503', null, 'the composite FK rejects a division from another tournament');
create temp table revisions as
  select id, schedule_revision from public.tournaments where id in (pg_temp.t(1), pg_temp.t(2));

set local role authenticated;
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), pg_temp.d(1)) ->> 'code',
  'not_found', 'authenticated role without auth.uid cannot modify metadata');
select set_config('request.jwt.claim.sub', pg_temp.user_id(2)::text, true);
select is_empty($$select 1 from public.division_quick_setup where tournament_id = pg_temp.t(1)$$,
  'another owner cannot read metadata');
select is((select count(*) from public.division_quick_setup), 1::bigint,
  'another owner can read only their own metadata');
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), pg_temp.d(1)),
  '{"version":1,"ok":false,"code":"not_found"}'::jsonb, 'another owner cannot mark the division as applied');

select set_config('request.jwt.claim.sub', pg_temp.user_id(1)::text, true);
select is((select count(*) from public.division_quick_setup), 2::bigint,
  'owner can select metadata for both owned tournaments only');
select throws_ok($$insert into public.division_quick_setup (division_id,tournament_id) values (pg_temp.d(2),pg_temp.t(1))$$,
  '42501', null, 'authenticated cannot insert');
select throws_ok($$update public.division_quick_setup set applied_team_count=999 where division_id=pg_temp.d(1)$$,
  '42501', null, 'authenticated cannot update');
select throws_ok($$delete from public.division_quick_setup where division_id=pg_temp.d(1)$$,
  '42501', null, 'authenticated cannot delete');
select throws_ok($$truncate public.division_quick_setup$$, '42501', null, 'authenticated cannot truncate');
select is(public.set_division_quick_setup_applied_v1(null, pg_temp.d(1)) ->> 'code',
  'invalid_payload', 'null tournament ID refused');
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), null) ->> 'code',
  'invalid_payload', 'null division ID refused');
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), pg_temp.d(3)) ->> 'code',
  'not_found', 'a division in another owned tournament is refused');
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), pg_temp.d(4)) ->> 'code',
  'not_found', 'a division in another tenant is refused');
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), pg_temp.d(1)),
  '{"version":1,"ok":true,"code":"applied","applied_team_count":2}'::jsonb,
  'owner marks applied with the actual count for the specified division');
select results_eq(
  'select template_id, estimated_team_count, applied_team_count from public.division_quick_setup where division_id = pg_temp.d(1)',
  $$values ('groups-double-elim-final',16,2)$$, 'the upsert preserves the template and estimate');
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), pg_temp.d(2)) -> 'applied_team_count',
  '0'::jsonb, 'missing metadata can be upserted when there are zero teams');
select results_eq(
  'select template_id, estimated_team_count, applied_team_count from public.division_quick_setup where division_id = pg_temp.d(2)',
  'values (null::text, null::integer, 0)', 'the new row leaves template and estimate unset');
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(2), pg_temp.d(3)) -> 'applied_team_count',
  '1'::jsonb, 'updating metadata is allowed after publication');
reset role;

select results_eq(
  'select id, schedule_revision from public.tournaments where id in (pg_temp.t(1), pg_temp.t(2)) order by id',
  'select id, schedule_revision from revisions order by id', 'marking applied never bumps schedule_revision');

insert into public.teams (tournament_id, division_id, name, team_no)
values (pg_temp.t(1), pg_temp.d(1), '丁隊', 3);
create temp table copy_result (result jsonb);
grant all on copy_result to authenticated;
set local role authenticated;
select is(public.set_division_quick_setup_applied_v1(pg_temp.t(1), pg_temp.d(1)) ->> 'applied_team_count',
  (select count(*)::text from public.teams where division_id = pg_temp.d(1)),
  'repeated mark recounts committed teams in the division');
insert into copy_result select public.copy_division_v1(pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)));
select is((select result -> 'ok' from copy_result), 'true'::jsonb, 'existing copy RPC succeeds');
select is_empty($$select 1 from public.division_quick_setup
  where division_id = (select (result ->> 'division_id')::uuid from copy_result)$$,
  'copy does not propagate quick-setup metadata');
select is(public.delete_division(pg_temp.t(1), pg_temp.d(1), pg_temp.rev(pg_temp.t(1)), '公開組') -> 'ok',
  'true'::jsonb, 'existing delete RPC succeeds');
reset role;
select is_empty($$select 1 from public.division_quick_setup where division_id = pg_temp.d(1)$$,
  'deleting a division cascades to its metadata');
select is((select count(*) from public.division_quick_setup where division_id in (pg_temp.d(2), pg_temp.d(3), pg_temp.d(4))),
  3::bigint, 'other metadata rows survive deletion');

select * from finish();
rollback;
