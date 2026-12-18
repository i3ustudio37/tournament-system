begin;
select no_plan();

select is((select count(*) from pg_constraint where conrelid='public.team_withdrawals'::regclass and contype='f'),1::bigint,'withdrawals has exactly one FK');
select ok((select confrelid='public.teams'::regclass and confdeltype='c' from pg_constraint where conrelid='public.team_withdrawals'::regclass and contype='f'),'sole FK references teams with cascade');

create function pg_temp.run_script(n text) returns void language plpgsql as $$
declare s text; begin select body into strict s from pgtap_scripts where name=n; execute s; end; $$;
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
 select ('f3800000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.request(n integer default 1) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',pg_temp.id(n)::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.id(n),'role','authenticated')::text,true);
 perform set_config('private.schedule_revision_markers','',true);
end; $$;
create function pg_temp.rev() returns bigint language sql stable as $$
 select schedule_revision from public.tournaments where id=pg_temp.id(101);
$$;
create function pg_temp.withdraw(rev bigint default null) returns jsonb language plpgsql as $$
declare r jsonb;
begin
 perform pg_temp.request();
 set local role authenticated;
 select public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(301),coalesce(rev,pg_temp.rev()),2) into r;
 reset role;
 return r;
end; $$;
insert into auth.users(id,email) values(pg_temp.id(1),'s11-owner@example.test'),(pg_temp.id(2),'s11-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values
 (pg_temp.id(101),pg_temp.id(1),'Withdrawal','s11-withdrawal'),
 (pg_temp.id(102),pg_temp.id(1),'Other','s11-other');
insert into public.divisions(id,tournament_id,name,division_order) values
 (pg_temp.id(201),pg_temp.id(101),'Open',1),(pg_temp.id(202),pg_temp.id(102),'Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values
 (pg_temp.id(301),pg_temp.id(101),pg_temp.id(201),'Team',1),
 (pg_temp.id(302),pg_temp.id(102),pg_temp.id(202),'Other',1);
select pg_temp.request();
select is(pg_temp.withdraw()->>'code','not_published','unpublished rejected');
set local session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.id(101);
set local session_replication_role=origin;
create temporary table team_before as select to_jsonb(t) row from public.teams t where id=pg_temp.id(301);
create temporary table rev_before as select pg_temp.rev() rev;
select is(pg_temp.withdraw(pg_temp.rev()-1)->>'code','stale_revision','stale preview rejected');
select is(pg_temp.withdraw()->>'code','ok','published owner withdraws');
select is(pg_temp.rev(),(select rev+1 from rev_before),'withdraw increments revision');
select is((select count(*) from public.team_withdrawals where tournament_id=pg_temp.id(101)),1::bigint,'state inserted');
select is((select detail->>'count' from public.operation_log where tournament_id=pg_temp.id(101) and action='withdraw'),'2','preview count logged');
select is(pg_temp.withdraw()->>'code','already_withdrawn','duplicate rejected');
select pg_temp.request();
set local role authenticated;
select throws_ok($$insert into public.team_withdrawals values(pg_temp.id(101),pg_temp.id(301),now(),pg_temp.id(1))$$,'42501',null,'direct insert denied');
select throws_ok($$update public.team_withdrawals set withdrawn_at=now()$$,'42501',null,'direct update denied');
select throws_ok($$delete from public.team_withdrawals$$,'42501',null,'direct delete denied');
select is(public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(302),pg_temp.rev(),0)->>'code','invalid_team','cross tournament team rejected');
reset role;
select pg_temp.request(2);
set local role authenticated;
select is((select count(*) from public.team_withdrawals),0::bigint,'nonowner sees no state');
select is(public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(301),0,0)->>'code','not_owner','nonowner withdraw denied');
select is(public.reinstate_team_v1(pg_temp.id(101),pg_temp.id(301))->>'code','not_owner','nonowner reinstate denied');
reset role;
set local role anon;
select throws_ok($$select * from public.team_withdrawals$$,'42501',null,'anon select denied');
select throws_ok($$select public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(301),0,0)$$,'42501',null,'anon withdraw denied');
select throws_ok($$select public.reinstate_team_v1(pg_temp.id(101),pg_temp.id(301))$$,'42501',null,'anon reinstate denied');
reset role;
select pg_temp.request();
create temporary table rev_withdrawn as select pg_temp.rev() rev;
set local role authenticated;
select is(public.reinstate_team_v1(pg_temp.id(101),pg_temp.id(301))->>'code','ok','owner reinstates');
reset role;
select is(pg_temp.rev(),(select rev+1 from rev_withdrawn),'reinstate increments revision');
select is((select count(*) from public.team_withdrawals where tournament_id=pg_temp.id(101)),0::bigint,'state removed');
select pg_temp.request();
set local role authenticated;
select is(public.reinstate_team_v1(pg_temp.id(101),pg_temp.id(301))->>'code','not_withdrawn','duplicate reinstate rejected');
reset role;
select is((select to_jsonb(t) from public.teams t where id=pg_temp.id(301)),(select row from team_before),'teams unchanged in every column');
select is((select array_agg(action order by id) from public.operation_log where tournament_id=pg_temp.id(101)),array['withdraw','reinstate'],'exactly one operation each');
select ok(prosecdef and pg_get_userbyid(proowner)='postgres' and 'search_path=""'=any(proconfig),proname||' secure definition')
 from pg_proc where oid in ('public.withdraw_team_v1(uuid,uuid,bigint,integer)'::regprocedure,'public.reinstate_team_v1(uuid,uuid)'::regprocedure);
select ok(has_function_privilege('authenticated',oid,'EXECUTE') and not has_function_privilege('anon',oid,'EXECUTE')
 and not has_function_privilege('service_role',oid,'EXECUTE') and not exists(select 1 from aclexplode(proacl) a where a.grantee=0),proname||' ACL')
 from pg_proc where oid in ('public.withdraw_team_v1(uuid,uuid,bigint,integer)'::regprocedure,'public.reinstate_team_v1(uuid,uuid)'::regprocedure);
select ok(not exists(select 1 from pg_publication_tables where schemaname='public' and tablename='team_withdrawals'),'not realtime published');
select ok(public.get_public_board_v1('s11-withdrawal')::text !~ 'withdrawn|withdrawals','public board has no withdrawal state');
select pg_temp.request();
set local role authenticated;
select is(public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(301),pg_temp.rev(),-1)->>'code','invalid_payload','negative count denied');
select is(public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(301),pg_temp.rev(),201)->>'code','invalid_payload','count over 200 denied');
select is(public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(301),null,1)->>'code','invalid_payload','null revision denied');
select is(public.withdraw_team_v1(pg_temp.id(101),pg_temp.id(301),pg_temp.rev(),null)->>'code','invalid_payload','null count denied');
select is(public.reinstate_team_v1(pg_temp.id(101),pg_temp.id(302))->>'code','invalid_team','reinstate cross tournament team denied');
select is(public.withdraw_team_v1(pg_temp.id(999),pg_temp.id(301),0,0)->>'code','not_owner','missing tournament hidden');
reset role;
select ok(relrowsecurity,'withdrawal RLS enabled') from pg_class where oid='public.team_withdrawals'::regclass;
select is((select count(*) from pg_policies where schemaname='public' and tablename='team_withdrawals' and cmd='SELECT' and roles=array['authenticated']::name[]),1::bigint,'only owner select policy');
select is((select count(*) from pg_policies where schemaname='public' and tablename='team_withdrawals'),1::bigint,'no write policies');
select ok(not has_table_privilege('service_role','public.team_withdrawals','SELECT,INSERT,UPDATE,DELETE'),'service role table denied');
select ok(not exists(select 1 from pg_class c cross join lateral aclexplode(c.relacl)a where c.oid='public.team_withdrawals'::regclass and a.grantee=0),'table PUBLIC ACL empty');
select pg_temp.run_script('down18c');
set local role anon;
select throws_ok($$select * from public.team_withdrawals$$,'42501',null,'M18c down still denies anon withdrawal state');
reset role;
insert into public.team_withdrawals(tournament_id,team_id,withdrawn_by) values(pg_temp.id(102),pg_temp.id(302),pg_temp.id(1));
select throws_ok($$insert into public.team_withdrawals(tournament_id,team_id,withdrawn_by) values(pg_temp.id(101),pg_temp.id(302),pg_temp.id(1))$$,'23503',null,'composite FK rejects cross tournament team');
delete from public.tournaments where id=pg_temp.id(102);
select is((select count(*) from public.team_withdrawals where tournament_id=pg_temp.id(102)),0::bigint,'tournament delete cascades via teams');
select * from finish();
rollback;
