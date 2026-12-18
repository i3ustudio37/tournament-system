begin;
select no_plan();
create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
 select ('96000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.req(owner_no integer default 1) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub',pg_temp.cid(owner_no)::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end $$;
create function pg_temp.rev(n integer default 100) returns bigint language sql as $$ select schedule_revision from public.tournaments where id=pg_temp.cid(n) $$;
insert into auth.users(id,email) values(pg_temp.cid(1),'cs-owner@example.test'),(pg_temp.cid(2),'cs-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
 select pg_temp.cid(n),case when n=101 then pg_temp.cid(2) else pg_temp.cid(1) end,'Security '||n,'c-security-'||n from generate_series(100,103) n;
insert into public.divisions(id,tournament_id,name,division_order)
 select pg_temp.cid(100+n),pg_temp.cid(n),'Open',1 from generate_series(100,103) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 select pg_temp.cid(200+n),pg_temp.cid(n),pg_temp.cid(100+n),1,'Round robin','round_robin',
 '{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}'::jsonb from generate_series(100,103) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values(pg_temp.cid(310),pg_temp.cid(100),pg_temp.cid(200),2,'Second','round_robin','{"format":"round_robin","pointsToWin":13}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
 select pg_temp.cid(n*10+i),pg_temp.cid(n),pg_temp.cid(100+n),'Team '||i,i from generate_series(100,103) n cross join generate_series(1,4) i;
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id)
 select pg_temp.cid(400+n),pg_temp.cid(n),pg_temp.cid(100+n),pg_temp.cid(200+n),'rr:r1:m1',1,pg_temp.cid(n*10+1),pg_temp.cid(n*10+2) from generate_series(102,103) n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id=pg_temp.cid(102);
set local session_replication_role=origin;
create function pg_temp.payload(kind text, tournament_no integer) returns jsonb language sql as $$
 select case when kind='score' then jsonb_build_object('version',1,'target',jsonb_build_object('expected',e,'next',jsonb_build_object('score_a',5,'score_b',2,'status','playing','end_scores',null)))
 else jsonb_build_object('version',1,'action','start','expected',e) end from (
 select jsonb_build_object('id',pg_temp.cid(400+tournament_no),'tournament_id',pg_temp.cid(tournament_no),'division_id',pg_temp.cid(100+tournament_no),'stage_id',pg_temp.cid(200+tournament_no),
 'match_key','rr:r1:m1','team_a_id',pg_temp.cid(tournament_no*10+1),'team_b_id',pg_temp.cid(tournament_no*10+2),
 'score_a',null,'score_b',null,'end_scores',null,'status','pending','actual_started_at',null) e) e $$;
create function pg_temp.call(fn text, tn integer default 100, r bigint default null) returns jsonb language plpgsql as $$ begin
 case fn
 when 'update_stage_v1' then return public.update_stage_v1(pg_temp.cid(tn),pg_temp.cid(100+tn),pg_temp.cid(200+tn),coalesce(r,pg_temp.rev(tn)),'Rename','round_robin','{"format":"round_robin","groupCount":1,"groupMethod":"random","sameUnit":"separate","pointsToWin":13,"advanceCount":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
 when 'delete_stage_v1' then return public.delete_stage_v1(pg_temp.cid(tn),pg_temp.cid(100+tn),pg_temp.cid(200+tn),coalesce(r,pg_temp.rev(tn)),'{}');
 when 'move_stage_v1' then return public.move_stage_v1(pg_temp.cid(tn),pg_temp.cid(100+tn),pg_temp.cid(200+tn),'down',coalesce(r,pg_temp.rev(tn)),'{}');
 when 'correct_match_score_v2' then return public.correct_match_score_v2(pg_temp.cid(tn),pg_temp.payload('score',tn));
 when 'set_match_start_v2' then return public.set_match_start_v2(pg_temp.cid(tn),pg_temp.payload('start',tn));
 end case;
 raise exception 'invalid test function';
end $$;
-- Inspect every new function and really invoke each under denied roles.
select ok(p.provolatile='v' and p.prosecdef and (
 select count(*)=1 and min(option_value) in ('','""') from pg_catalog.pg_options_to_table(p.proconfig) where option_name='search_path'), p.proname||' volatile definer empty search_path')
from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('correct_match_score_v2','set_match_start_v2','update_stage_v1','delete_stage_v1','move_stage_v1') order by p.proname;
select ok(has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('anon',p.oid,'EXECUTE') and not has_function_privilege('service_role',p.oid,'EXECUTE')
 and not exists (select 1 from aclexplode(p.proacl) a where a.grantee=0 and a.privilege_type='EXECUTE'),p.proname||' only authenticated external execute')
from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('correct_match_score_v2','set_match_start_v2','update_stage_v1','delete_stage_v1','move_stage_v1') order by p.proname;
set local role anon;
select throws_ok($$select public.correct_match_score_v2(null::uuid,'{}'::jsonb)$$,'42501','permission denied for function correct_match_score_v2','anon denied correct_match_score_v2');
select throws_ok($$select public.set_match_start_v2(null::uuid,'{}'::jsonb)$$,'42501','permission denied for function set_match_start_v2','anon denied set_match_start_v2');
select throws_ok($$select public.update_stage_v1(null::uuid,null::uuid,null::uuid,0,null::text,null::text,'{}'::jsonb)$$,'42501','permission denied for function update_stage_v1','anon denied update_stage_v1');
select throws_ok($$select public.delete_stage_v1(null::uuid,null::uuid,null::uuid,0,'{}'::uuid[])$$,'42501','permission denied for function delete_stage_v1','anon denied delete_stage_v1');
select throws_ok($$select public.move_stage_v1(null::uuid,null::uuid,null::uuid,'down'::text,0,'{}'::uuid[])$$,'42501','permission denied for function move_stage_v1','anon denied move_stage_v1');
reset role;
set local role service_role;
select throws_ok($$select public.correct_match_score_v2(null::uuid,'{}'::jsonb)$$,'42501','permission denied for function correct_match_score_v2','service_role denied correct_match_score_v2');
select throws_ok($$select public.set_match_start_v2(null::uuid,'{}'::jsonb)$$,'42501','permission denied for function set_match_start_v2','service_role denied set_match_start_v2');
select throws_ok($$select public.update_stage_v1(null::uuid,null::uuid,null::uuid,0,null::text,null::text,'{}'::jsonb)$$,'42501','permission denied for function update_stage_v1','service_role denied update_stage_v1');
select throws_ok($$select public.delete_stage_v1(null::uuid,null::uuid,null::uuid,0,'{}'::uuid[])$$,'42501','permission denied for function delete_stage_v1','service_role denied delete_stage_v1');
select throws_ok($$select public.move_stage_v1(null::uuid,null::uuid,null::uuid,'down'::text,0,'{}'::uuid[])$$,'42501','permission denied for function move_stage_v1','service_role denied move_stage_v1');
reset role;
select pg_temp.req(2);
select is(pg_temp.call('correct_match_score_v2',102)->>'code','not_owner','correct_match_score_v2 rejects other owner before lock');
select is(pg_temp.call('correct_match_score_v2',199)->>'code','not_owner','correct_match_score_v2 nonexistent indistinguishable');
select pg_temp.req();
select set_config('private.schedule_revision_markers',pg_temp.cid(102)::text,true);
select is(pg_temp.call('correct_match_score_v2',102)->>'code','invalid_transaction_state','correct_match_score_v2 refuses marker');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=9223372036854775807 where id=pg_temp.cid(102);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('correct_match_score_v2',102)->>'code','version_exhausted','correct_match_score_v2 refuses exhausted revision');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=10 where id=pg_temp.cid(102);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('correct_match_score_v2',103)->>'code','not_published','correct_match_score_v2 unpublished rejected');
select is(public.correct_match_score_v2(pg_temp.cid(102),'{}')->>'code','invalid_payload','correct_match_score_v2 malformed payload');
select pg_temp.req(2);
select is(pg_temp.call('set_match_start_v2',102)->>'code','not_owner','set_match_start_v2 rejects other owner before lock');
select is(pg_temp.call('set_match_start_v2',199)->>'code','not_owner','set_match_start_v2 nonexistent indistinguishable');
select pg_temp.req();
select set_config('private.schedule_revision_markers',pg_temp.cid(102)::text,true);
select is(pg_temp.call('set_match_start_v2',102)->>'code','invalid_transaction_state','set_match_start_v2 refuses marker');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=9223372036854775807 where id=pg_temp.cid(102);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('set_match_start_v2',102)->>'code','version_exhausted','set_match_start_v2 refuses exhausted revision');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=10 where id=pg_temp.cid(102);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('set_match_start_v2',103)->>'code','not_published','set_match_start_v2 unpublished rejected');
select is(public.set_match_start_v2(pg_temp.cid(102),'{}')->>'code','invalid_payload','set_match_start_v2 malformed payload');
select pg_temp.req(2);
select is(pg_temp.call('update_stage_v1',100)->>'code','not_owner','update_stage_v1 rejects other owner before lock');
select is(pg_temp.call('update_stage_v1',199)->>'code','not_owner','update_stage_v1 nonexistent indistinguishable');
select pg_temp.req();
select set_config('private.schedule_revision_markers',pg_temp.cid(100)::text,true);
select is(pg_temp.call('update_stage_v1',100)->>'code','invalid_transaction_state','update_stage_v1 refuses marker');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=9223372036854775807 where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('update_stage_v1',100)->>'code','version_exhausted','update_stage_v1 refuses exhausted revision');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=10 where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('update_stage_v1',100,9)->>'code','stale_revision','update_stage_v1 stale revision');
select pg_temp.req(2);
select is(pg_temp.call('delete_stage_v1',100)->>'code','not_owner','delete_stage_v1 rejects other owner before lock');
select is(pg_temp.call('delete_stage_v1',199)->>'code','not_owner','delete_stage_v1 nonexistent indistinguishable');
select pg_temp.req();
select set_config('private.schedule_revision_markers',pg_temp.cid(100)::text,true);
select is(pg_temp.call('delete_stage_v1',100)->>'code','invalid_transaction_state','delete_stage_v1 refuses marker');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=9223372036854775807 where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('delete_stage_v1',100)->>'code','version_exhausted','delete_stage_v1 refuses exhausted revision');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=10 where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('delete_stage_v1',100,9)->>'code','stale_revision','delete_stage_v1 stale revision');
select pg_temp.req(2);
select is(pg_temp.call('move_stage_v1',100)->>'code','not_owner','move_stage_v1 rejects other owner before lock');
select is(pg_temp.call('move_stage_v1',199)->>'code','not_owner','move_stage_v1 nonexistent indistinguishable');
select pg_temp.req();
select set_config('private.schedule_revision_markers',pg_temp.cid(100)::text,true);
select is(pg_temp.call('move_stage_v1',100)->>'code','invalid_transaction_state','move_stage_v1 refuses marker');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=9223372036854775807 where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('move_stage_v1',100)->>'code','version_exhausted','move_stage_v1 refuses exhausted revision');
set local session_replication_role=replica;
update public.tournaments set schedule_revision=10 where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('move_stage_v1',100,9)->>'code','stale_revision','move_stage_v1 stale revision');
select pg_temp.req(2);
select is(public.save_stage_draw_v1(pg_temp.cid(101),pg_temp.cid(201),pg_temp.cid(301),pg_temp.rev(101),'draw',null,
 jsonb_build_object('version',1,'kind','groups','method','random','sameUnit','separate','groupCount',1,
 'inputTeamIds',(select jsonb_agg(pg_temp.cid(1010+i)::text order by i) from generate_series(1,4) i),
 'groups',jsonb_build_array((select jsonb_agg(pg_temp.cid(1010+i)::text order by i) from generate_series(1,4) i))))->>'code','saved','other tenant has current draw');
select pg_temp.req();
create temp table cross_before as select pg_temp.rev() revision,(select count(*) from public.stage_draw_audits where tournament_id=pg_temp.cid(101)) audits;
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(301),pg_temp.rev(),'{}')->>'code','wrong_division','delete foreign stage rejected');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(301),'down',pg_temp.rev(),'{}')->>'code','wrong_division','move foreign stage rejected');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(301),pg_temp.rev(),'Leak','round_robin','{}')->>'code','not_found','update foreign stage not found after owner check');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),array[pg_temp.cid(301)])->>'code','wrong_division','delete foreign clear rejected');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'down',pg_temp.rev(),array[pg_temp.cid(301)])->>'code','wrong_division','move foreign clear rejected');
select is(pg_temp.rev(),(select revision from cross_before),'cross tenant attempts preserve A revision');
select ok((select is_current from public.stage_draws where stage_id=pg_temp.cid(301)),'cross tenant attempts preserve B current draw');
select is((select count(*) from public.stage_draw_audits where tournament_id=pg_temp.cid(101)),(select audits from cross_before),'cross tenant attempts create no B audits');
set local session_replication_role=replica;
update public.tournaments set is_public=true where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('delete_stage_v1')->>'code','tournament_published','delete_stage_v1 is_public guard');
set local session_replication_role=replica;
update public.tournaments set is_public=false where id=pg_temp.cid(100);
set local session_replication_role=origin;
set local session_replication_role=replica;
update public.tournaments set published_at=now() where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('delete_stage_v1')->>'code','tournament_published','delete_stage_v1 published_at guard');
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('delete_stage_v1',103)->>'code','existing_matches','delete_stage_v1 refuses existing division matches');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),null)->>'code','invalid_payload','delete_stage_v1 rejects null list');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),array[null::uuid])->>'code','invalid_payload','delete_stage_v1 rejects null entry');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),array[pg_temp.cid(300),pg_temp.cid(300)])->>'code','invalid_payload','delete_stage_v1 rejects duplicate');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),array_fill(pg_temp.cid(300),array[65]))->>'code','invalid_payload','delete_stage_v1 rejects over 64');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(201),pg_temp.cid(300),pg_temp.rev(),'{}')->>'code','wrong_division','delete_stage_v1 division scope');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),null,'{}')->>'code','stale_revision','delete_stage_v1 NULL revision');
select is(public.delete_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),array[pg_temp.cid(300)])->>'code','draw_clear_required','delete_stage_v1 extra confirmation without draw');
set local session_replication_role=replica;
update public.tournaments set is_public=true where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('move_stage_v1')->>'code','tournament_published','move_stage_v1 is_public guard');
set local session_replication_role=replica;
update public.tournaments set is_public=false where id=pg_temp.cid(100);
set local session_replication_role=origin;
set local session_replication_role=replica;
update public.tournaments set published_at=now() where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('move_stage_v1')->>'code','tournament_published','move_stage_v1 published_at guard');
set local session_replication_role=replica;
update public.tournaments set published_at=null where id=pg_temp.cid(100);
set local session_replication_role=origin;
select pg_temp.req();
select is(pg_temp.call('move_stage_v1',103)->>'code','existing_matches','move_stage_v1 refuses existing division matches');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'down',pg_temp.rev(),null)->>'code','invalid_payload','move_stage_v1 rejects null list');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'down',pg_temp.rev(),array[null::uuid])->>'code','invalid_payload','move_stage_v1 rejects null entry');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'down',pg_temp.rev(),array[pg_temp.cid(300),pg_temp.cid(300)])->>'code','invalid_payload','move_stage_v1 rejects duplicate');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'down',pg_temp.rev(),array_fill(pg_temp.cid(300),array[65]))->>'code','invalid_payload','move_stage_v1 rejects over 64');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(201),pg_temp.cid(300),'down',pg_temp.rev(),'{}')->>'code','wrong_division','move_stage_v1 division scope');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'down',null,'{}')->>'code','stale_revision','move_stage_v1 NULL revision');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'down',pg_temp.rev(),array[pg_temp.cid(300)])->>'code','draw_clear_required','move_stage_v1 extra confirmation without draw');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),null,pg_temp.rev(),'{}')->>'code','invalid_payload','move invalid direction null');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'left',pg_temp.rev(),'{}')->>'code','invalid_payload','move invalid direction left');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),'up',pg_temp.rev(),'{}')->>'code','stage_at_edge','move at first boundary');
select is(public.move_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(310),'down',pg_temp.rev(),'{}')->>'code','stage_at_edge','move at last boundary');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),null,'round_robin','{}')->>'code','invalid_payload','update rejects null name');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),'','round_robin','{}')->>'code','invalid_payload','update rejects empty name');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),repeat('x',81),'round_robin','{}')->>'code','invalid_payload','update rejects long name');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),'Valid',null,'{}')->>'code','invalid_payload','update rejects null enum');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),'Valid','invalid','{}')->>'code','invalid_payload','update rejects unknown enum');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),'Valid','round_robin',null)->>'code','invalid_payload','update rejects null config');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),'Valid','round_robin','[]')->>'code','invalid_payload','update rejects array config');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),pg_temp.rev(),'Valid','round_robin',jsonb_build_object('x',repeat('x',65537)))->>'code','invalid_payload','update rejects large config');
select is(public.update_stage_v1(pg_temp.cid(100),pg_temp.cid(200),pg_temp.cid(300),null,'Valid','round_robin','{}')->>'code','stale_revision','update NULL revision');
select * from finish();
rollback;
