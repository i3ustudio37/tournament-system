begin;
select no_plan();
select is((select array_agg(conname::text order by conname) from pg_constraint
 where contype='f' and connamespace='public'::regnamespace and confrelid='auth.users'::regclass),
 array['tournaments_owner_id_fkey'],'only tournament owner references auth.users');
select is((select count(*) from pg_attribute where
 (attrelid,attname) in (('public.stage_draws'::regclass,'created_by'),('public.stage_draw_audits'::regclass,'actor'))
 and atttypid='uuid'::regtype and not attnotnull and not attisdropped),2::bigint,'both nullable UUID columns retained');
select lives_ok('select pg_temp.draw_and_redraw()','real draw and redraw succeed');
select is((select count(*) from public.stage_draws where tournament_id='10000000-0000-4000-8000-00000000e411'),2::bigint,'two draw versions exist');
select is((select count(*) from public.stage_draw_audits where tournament_id='10000000-0000-4000-8000-00000000e411'),2::bigint,'two audit entries exist');
select is((select count(*) from public.operation_log where tournament_id='10000000-0000-4000-8000-00000000e411'),1::bigint,'cascade has a nonempty operation log fixture');
savepoint unpublished;
select lives_ok($$delete from auth.users where id='00000000-0000-4000-8000-00000000e411'$$,'same transaction owner deletion succeeds');
select * from pg_temp.assert_deleted();
rollback to unpublished;
update public.tournaments set published_at=now(),is_public=true where id='10000000-0000-4000-8000-00000000e411';
select throws_ok($$delete from auth.users where id='00000000-0000-4000-8000-00000000e411'$$,'55000',null,'published owner deletion remains blocked');
select pg_temp.begin_request('00000000-0000-4000-8000-00000000e411');
select is(public.cancel_tournament('10000000-0000-4000-8000-00000000e411',
 (select schedule_revision from public.tournaments where id='10000000-0000-4000-8000-00000000e411'),'Draw snapshots')->>'ok','true','real cancellation succeeds');
select lives_ok($$delete from auth.users where id='00000000-0000-4000-8000-00000000e411'$$,'cancelled owner deletion succeeds');
select * from pg_temp.assert_deleted();
select * from finish();
rollback;
