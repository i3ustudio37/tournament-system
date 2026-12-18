begin;
select no_plan();
create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
 select ('99000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.req() returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub',pg_temp.cid(1)::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end $$;
create function pg_temp.rev() returns bigint language sql as $$ select schedule_revision from public.tournaments where id=pg_temp.cid(100) $$;
create function pg_temp.op(kind text, n integer, clears uuid[] default '{}', direction text default 'down', r bigint default null) returns jsonb language plpgsql as $$ begin
 if kind='delete' then return public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(n),coalesce(r,pg_temp.rev()),clears); end if;
 return public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(n),direction,coalesce(r,pg_temp.rev()),clears);
end $$;
create function pg_temp.state() returns jsonb language sql as $$
 select jsonb_build_array(
 (select jsonb_agg(to_jsonb(s) order by s.id) from public.stages s where tournament_id=pg_temp.cid(100)),
 (select jsonb_agg(to_jsonb(d) order by d.id) from public.stage_draws d where tournament_id=pg_temp.cid(100)),
 (select jsonb_agg(to_jsonb(a) order by a.id) from public.stage_draw_audits a where tournament_id=pg_temp.cid(100)),pg_temp.rev()) $$;
insert into auth.users(id,email) values(pg_temp.cid(1),'co-owner@example.test'),(pg_temp.cid(2),'co-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values(pg_temp.cid(100),pg_temp.cid(1),'C order','c-order'),(pg_temp.cid(101),pg_temp.cid(2),'Other','c-order-other');
insert into public.divisions(id,tournament_id,name,division_order) values(pg_temp.cid(200),pg_temp.cid(100),'Open',1),(pg_temp.cid(201),pg_temp.cid(101),'Other',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 select pg_temp.cid(300+n),pg_temp.cid(100),pg_temp.cid(200),n,'Stage '||n,'round_robin',
 '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'::jsonb
 from generate_series(1,3) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.cid(399),pg_temp.cid(101),pg_temp.cid(201),1,'Other stage','round_robin','{"format":"round_robin","pointsToWin":13}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
 select pg_temp.cid(400+n),pg_temp.cid(100),pg_temp.cid(200),'Team '||n,n from generate_series(1,4) n;
create function pg_temp.draw(n integer) returns jsonb language sql as $$
 select public.save_stage_draw_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(n),pg_temp.rev(),'draw',null,
 jsonb_build_object('version',1,'kind','groups','method','random','sameUnit','separate','groupCount',1,
 'inputTeamIds',(select jsonb_agg(pg_temp.cid(400+i)::text order by i) from generate_series(1,4) i),
 'groups',jsonb_build_array((select jsonb_agg(pg_temp.cid(400+i)::text order by i) from generate_series(1,4) i)))) $$;
select pg_temp.req();
select is(pg_temp.draw(301)->>'code','saved','fixture draws first stage');
select pg_temp.req();
create temp table saved as select pg_temp.state() state,pg_temp.rev() revision;
select is(pg_temp.op('move',301)->>'code','draw_clear_required','missing confirmation rejected before deferred guard');
select is(pg_temp.state(),(select state from saved),'missing clear changes nothing');
select is(pg_temp.op('move',301,array[pg_temp.cid(301),pg_temp.cid(302)])->>'code','draw_clear_required','extra clear rejected');
select is(pg_temp.op('move',301,array[pg_temp.cid(399)])->>'code','wrong_division','foreign tournament clear rejected');
select is(pg_temp.state(),(select state from saved),'foreign clear changes no stages draws audits or revision');
set local role authenticated;
select is(pg_temp.op('move',301,array[pg_temp.cid(301)])->>'ok','true','drawn first stage moves atomically');
reset role;
select is(pg_temp.rev(),(select revision+1 from saved),'move bumps once');
select is((select array_agg(id order by stage_order) from public.stages where division_id=pg_temp.cid(200)),array[pg_temp.cid(302),pg_temp.cid(301),pg_temp.cid(303)],'move swaps neighbors');
select lives_ok('set constraints all immediate','move satisfies deferred guards');
set constraints public.stages_draw_first_stage_guard deferred;
select is((select count(*)::integer from public.stage_draws where stage_id=pg_temp.cid(301) and is_current),0,'moved draw cleared');
select is((select jsonb_build_array(stage_name,actor,prev_version,prev_groups) from public.stage_draw_audits where stage_id=pg_temp.cid(301) and next_version is null),
 jsonb_build_array('Stage 1',pg_temp.cid(1),1,jsonb_build_array((select jsonb_agg(pg_temp.cid(400+i)::text order by i) from generate_series(1,4) i))),'move audit preserves actor name version and original groups');
select pg_temp.req();
select is(pg_temp.op('delete',303,'{}','down',(select revision from saved))->>'code','stale_revision','old revision rejected');
select pg_temp.req();
select is(pg_temp.draw(302)->>'code','saved','new first stage drawn');
select pg_temp.req();
update saved set state=pg_temp.state(), revision=pg_temp.rev();
create function pg_temp.fail_order() returns trigger language plpgsql as $$ begin raise exception 'injected order failure'; end $$;
create trigger prelaunch_c_fail_order before update of stage_order on public.stages for each row execute function pg_temp.fail_order();
select throws_ok($$select pg_temp.op('move',302,array[pg_temp.cid(302)])$$,'P0001','injected order failure','move failure injected after draw clear');
select is(pg_temp.state(),(select state from saved),'failed move rolls back stages order draw audit and revision');
select throws_ok($$select pg_temp.op('delete',302,array[pg_temp.cid(302)])$$,'P0001','injected order failure','delete failure injected after draw clear and deletion');
select is(pg_temp.state(),(select state from saved),'failed delete rolls back stages count order draw audit and revision');
drop trigger prelaunch_c_fail_order on public.stages;
set local role authenticated;
select is(pg_temp.op('delete',302,array[pg_temp.cid(302)])->>'ok','true','drawn first stage deleted atomically');
reset role;
select is(pg_temp.rev(),(select revision+1 from saved),'delete bumps once');
select is((select array_agg(stage_order order by stage_order) from public.stages where division_id=pg_temp.cid(200)),array[1,2],'delete closes order gap');
select lives_ok('set constraints all immediate','delete satisfies deferred guards');
select is((select count(*)::integer from public.stage_draw_audits where stage_id is null and tournament_id=pg_temp.cid(100) and stage_name='Stage 2' and next_version is null),1,'deleted stage audit survives with name and tournament');
select ok(position('set constraints public.stages_draw_first_stage_guard immediate' in lower(pg_get_functiondef('public.move_stage_v1(uuid,uuid,uuid,text,bigint,uuid[])'::regprocedure)))>0,'move forces deferred guard inside RPC');
select ok(position('set constraints public.stages_draw_first_stage_guard immediate' in lower(pg_get_functiondef('public.delete_stage_v1(uuid,uuid,uuid,bigint,uuid[])'::regprocedure)))>0,'delete forces deferred guard inside RPC');
select * from finish();
rollback;
