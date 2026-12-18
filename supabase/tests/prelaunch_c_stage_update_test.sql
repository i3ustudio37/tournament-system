begin;
select no_plan();
create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
 select ('98000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.req() returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub',pg_temp.cid(1)::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end $$;
create function pg_temp.rev() returns bigint language sql as $$ select schedule_revision from public.tournaments where id=pg_temp.cid(100) $$;
create function pg_temp.upd(r bigint, n text default 'Renamed', f text default 'round_robin', c jsonb default '{"format":"round_robin","pointsToWin":13}') returns jsonb language sql as $$
 select public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),r,n,f,c) $$;
insert into auth.users(id,email) values(pg_temp.cid(1),'cu-owner@example.test'),(pg_temp.cid(2),'cu-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.cid(100),pg_temp.cid(1),'C update','c-update');
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.cid(200),pg_temp.cid(100),'Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.cid(300),pg_temp.cid(100),pg_temp.cid(200),1,'Original','round_robin','{"format":"round_robin","pointsToWin":13}');
select pg_temp.req();
create temp table old_screen as select pg_temp.rev() revision;
set local role authenticated;
select is(pg_temp.upd(pg_temp.rev()) ->> 'ok','true','stage update succeeds');
reset role;
select is(pg_temp.rev(),(select revision+1 from old_screen),'revision exactly +1');
select pg_temp.req();
select is(pg_temp.upd((select revision from old_screen),'Stale') ->> 'code','stale_revision','old editor refused');
select is((select name from public.stages where id=pg_temp.cid(300)),'Renamed','first editor preserved');
select pg_temp.req();
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id=pg_temp.cid(100);
set local session_replication_role=origin;
select is(pg_temp.upd(pg_temp.rev(),'Published rename') ->> 'ok','true','published rename remains allowed');
select pg_temp.req();
create temp table published_rev as select pg_temp.rev() revision;
select throws_ok($$select pg_temp.upd(pg_temp.rev(),'Format change','single_elim','{"format":"single_elim","pointsToWin":13}')$$, '55000', 'tournament_published', 'published format change guarded');
select is(pg_temp.rev(),(select revision from published_rev),'guard failure preserves revision');
select * from finish();
rollback;
