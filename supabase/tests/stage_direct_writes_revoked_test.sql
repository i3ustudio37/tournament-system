-- #269 item 1 (M29, 20261103090000_revoke_stage_direct_writes.sql):
-- authenticated keeps INSERT and SELECT on public.stages, loses UPDATE and
-- DELETE, and the stages_owner_update / stages_owner_delete policies are gone.
-- Owners edit, move and delete stages only through the SECURITY DEFINER v1
-- RPCs; cascades from divisions and tournaments still remove stages.
begin;
select no_plan();

create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
  select ('98690000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.rev(t uuid) returns bigint language sql as $$
  select schedule_revision from public.tournaments where id = t $$;
-- Each RPC call is a new request: clear the per-transaction revision marker.
create function pg_temp.req() returns void language plpgsql as $$ begin
  perform set_config('private.schedule_revision_markers', '', true);
end $$;

insert into auth.users (id, email) values (pg_temp.cid(1), 'm29-owner@example.test');
insert into public.tournaments (id, owner_id, name, public_slug) values
  (pg_temp.cid(100), pg_temp.cid(1), 'M29 main', 'm29-main'),
  (pg_temp.cid(101), pg_temp.cid(1), 'M29 doomed', 'm29-doomed');
insert into public.divisions (id, tournament_id, name, division_order) values
  (pg_temp.cid(200), pg_temp.cid(100), 'Open', 1),
  (pg_temp.cid(201), pg_temp.cid(100), 'Doomed division', 2),
  (pg_temp.cid(202), pg_temp.cid(101), 'Open', 1);
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
  select pg_temp.cid(300 + n), pg_temp.cid(100), pg_temp.cid(200), n, 'Stage ' || n, 'round_robin',
    '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'::jsonb
  from generate_series(1, 3) as n;
insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config) values
  (pg_temp.cid(310), pg_temp.cid(100), pg_temp.cid(201), 1, 'Division cascade', 'single_elim', '{"format":"single_elim","pointsToWin":13}'),
  (pg_temp.cid(320), pg_temp.cid(101), pg_temp.cid(202), 1, 'Tournament cascade', 'single_elim', '{"format":"single_elim","pointsToWin":13}');

-- 1. Catalog state.
-- The plan's exact ACL is service_role=arwdDxtm. The local Supabase image
-- grants service_role only Dxtm on public tables, so either exact string is
-- accepted for service_role; authenticated and postgres must match exactly.
select ok(
  (select array_agg(a::text order by a::text) from unnest((select relacl from pg_class where oid = 'public.stages'::regclass)) as a)::text
    in ('{authenticated=ar/postgres,postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}',
        '{authenticated=ar/postgres,postgres=arwdDxtm/postgres,service_role=Dxtm/postgres}'),
  'stages ACL is exactly authenticated=ar, postgres=arwdDxtm, service_role (arwdDxtm or local Dxtm)');
select is(has_table_privilege('authenticated', 'public.stages', 'UPDATE'), false, 'authenticated has no UPDATE on stages');
select is(has_table_privilege('authenticated', 'public.stages', 'DELETE'), false, 'authenticated has no DELETE on stages');
select is(has_table_privilege('authenticated', 'public.stages', 'INSERT'), true, 'authenticated keeps INSERT on stages');
select is(has_table_privilege('authenticated', 'public.stages', 'SELECT'), true, 'authenticated keeps SELECT on stages');
select is(has_table_privilege('anon', 'public.stages', 'UPDATE'), false, 'anon has no UPDATE on stages');
select is(has_table_privilege('anon', 'public.stages', 'DELETE'), false, 'anon has no DELETE on stages');
select is(has_any_column_privilege('authenticated', 'public.stages', 'UPDATE'), false, 'authenticated has no column UPDATE on stages');
select is((select count(*)::integer from pg_attribute where attrelid = 'public.stages'::regclass and attacl is not null), 0,
  'no column-level ACL on stages');
select is((select count(*)::integer from pg_policies where schemaname = 'public' and tablename = 'stages'
  and policyname in ('stages_owner_update', 'stages_owner_delete')), 0, 'stages owner update/delete policies are dropped');
select is_empty($q$
  select n.nspname || '.' || p.proname
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where not p.prosecdef
    and n.nspname not in ('pg_catalog', 'information_schema')
    and n.nspname !~ '^pg_'
    and p.prosrc ~* '(update\s+public\.stages|delete\s+from\s+public\.stages)'
$q$, 'no non-SECURITY DEFINER function updates or deletes public.stages');

-- 2. The owner, as authenticated, cannot write stages directly.
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.cid(1), 'role', 'authenticated')::text, true);
set local role authenticated;

select is((select count(*)::integer from public.stages where tournament_id = pg_temp.cid(100)), 4, 'owner can read own stages');
select throws_ok(format('update public.stages set name = %L where id = %L', 'Hijacked', pg_temp.cid(301)),
  '42501', 'permission denied for table stages', 'owner direct UPDATE of own stage is denied');
select throws_ok(format('delete from public.stages where id = %L', pg_temp.cid(301)),
  '42501', 'permission denied for table stages', 'owner direct DELETE of own stage is denied');
select throws_ok(format($f$insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
    values (%L, %L, %L, 1, 'Upserted', 'round_robin', '{"format":"round_robin","pointsToWin":13}')
    on conflict (id) do update set name = excluded.name$f$, pg_temp.cid(301), pg_temp.cid(100), pg_temp.cid(200)),
  '42501', 'permission denied for table stages', 'owner INSERT ... ON CONFLICT DO UPDATE of own stage is denied');
select is((select name from public.stages where id = pg_temp.cid(301)), 'Stage 1', 'denied writes left the stage unchanged');

-- 3. The same identity still edits, moves and deletes through the RPCs.
select pg_temp.req();
select is(public.update_stage_v1(pg_temp.cid(100), pg_temp.cid(200), pg_temp.cid(301), pg_temp.rev(pg_temp.cid(100)),
  'Renamed', 'round_robin', (select config from public.stages where id = pg_temp.cid(301)))->>'ok', 'true',
  'owner update_stage_v1 succeeds');
select is((select name from public.stages where id = pg_temp.cid(301)), 'Renamed', 'update_stage_v1 persisted the rename');

select pg_temp.req();
select is(public.move_stage_v1(pg_temp.cid(100), pg_temp.cid(200), pg_temp.cid(301), 'down',
  pg_temp.rev(pg_temp.cid(100)), '{}')->>'ok', 'true', 'owner move_stage_v1 succeeds');
select is((select array_agg(id order by stage_order) from public.stages where division_id = pg_temp.cid(200)),
  array[pg_temp.cid(302), pg_temp.cid(301), pg_temp.cid(303)], 'move_stage_v1 swapped the neighbours');

select pg_temp.req();
select is(public.delete_stage_v1(pg_temp.cid(100), pg_temp.cid(200), pg_temp.cid(303),
  pg_temp.rev(pg_temp.cid(100)), '{}')->>'ok', 'true', 'owner delete_stage_v1 succeeds');
select is((select count(*)::integer from public.stages where id = pg_temp.cid(303)), 0, 'delete_stage_v1 removed the stage');

select lives_ok(format($f$insert into public.stages (id, tournament_id, division_id, stage_order, name, format, config)
    values (%L, %L, %L, 3, 'Inserted', 'single_elim', '{"format":"single_elim","pointsToWin":13}')$f$,
    pg_temp.cid(304), pg_temp.cid(100), pg_temp.cid(200)),
  'owner direct INSERT of a new stage still succeeds');
select is((select name from public.stages where id = pg_temp.cid(304)), 'Inserted', 'inserted stage is visible to the owner');

-- 4. Cascades still remove stages when the owner deletes a division or a tournament.
select pg_temp.req();
select is(public.delete_division(pg_temp.cid(100), pg_temp.cid(201), pg_temp.rev(pg_temp.cid(100)), 'Doomed division')->>'ok', 'true',
  'owner delete_division succeeds');
select lives_ok(format('delete from public.tournaments where id = %L', pg_temp.cid(101)), 'owner deletes own tournament');

reset role;
select is((select count(*)::integer from public.divisions where id = pg_temp.cid(201)), 0, 'division row is gone');
select is((select count(*)::integer from public.stages where division_id = pg_temp.cid(201) or id = pg_temp.cid(310)), 0,
  'division delete cascaded to its stages');
select is((select count(*)::integer from public.tournaments where id = pg_temp.cid(101)), 0, 'tournament row is gone');
select is((select count(*)::integer from public.stages where tournament_id = pg_temp.cid(101) or id = pg_temp.cid(320)), 0,
  'tournament delete cascaded to its stages');
select is((select count(*)::integer from public.stages where division_id = pg_temp.cid(200)), 3,
  'unrelated division keeps its stages');

select * from finish();
rollback;
