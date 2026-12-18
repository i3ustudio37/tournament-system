begin;
select no_plan();
create function pg_temp.qid(n integer) returns uuid language sql immutable as $$
 select ('f3900000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.post(t integer, content text, k integer default null, u integer default 1) returns jsonb language plpgsql as $$
declare r jsonb; begin
 perform set_config('request.jwt.claim.sub',case when u is null then '' else pg_temp.qid(u)::text end,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',case when u is null then null else pg_temp.qid(u) end,'role','authenticated')::text,true);
 execute 'set local role authenticated';
 r:=public.post_announcement_v1(pg_temp.qid(t),content,case when k is null then null else pg_temp.qid(k) end);
 execute 'reset role'; return r;
end; $$;
create function pg_temp.del(t integer, a uuid) returns jsonb language plpgsql as $$
declare r jsonb; begin
 perform set_config('request.jwt.claim.sub',pg_temp.qid(1)::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.qid(1),'role','authenticated')::text,true);
 execute 'set local role authenticated';
 r:=public.delete_announcement_v1(pg_temp.qid(t),a);
 execute 'reset role'; return r;
end; $$;
delete from vault.secrets where name in ('push_gateway_secret','push_dispatch_secret','push_dispatch_url');
select from vault.create_secret('tap-gateway','push_gateway_secret');
insert into auth.users(id,email) values(pg_temp.qid(1),'quota-owner@example.test'),(pg_temp.qid(2),'quota-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
 select pg_temp.qid(n),pg_temp.qid(1),'Quota '||n,'quota-tap-'||n from generate_series(101,104)n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id in(select pg_temp.qid(n) from generate_series(101,103)n);
set local session_replication_role=origin;
select ok(p.prosecdef,'catalog: SECURITY DEFINER') from pg_proc p where oid='public.post_announcement_v1(uuid,text,uuid)'::regprocedure;
select ok('search_path=""'=any(p.proconfig),'catalog: empty search_path') from pg_proc p where oid='public.post_announcement_v1(uuid,text,uuid)'::regprocedure;
select is((select array_agg(pg_get_userbyid(a.grantee) order by pg_get_userbyid(a.grantee))
 from pg_proc p cross join lateral aclexplode(p.proacl)a where p.oid='public.post_announcement_v1(uuid,text,uuid)'::regprocedure
 and a.privilege_type='EXECUTE' and a.grantee<>p.proowner),array['authenticated']::name[],'catalog: only authenticated executes apart from owner');
select is(pg_temp.post(101,'Daily '||n,1000+n)->>'ok','true','post #'||n) from generate_series(1,10)n;
select is(pg_temp.post(101,'Eleventh')->>'code','daily_limit','eleventh blocked');
select is(pg_temp.post(101,'Daily 2',1002)->>'replayed','true','live replay works at full quota');
select is(pg_temp.del(101,(select id from public.announcements where client_key=pg_temp.qid(1001)))->>'ok','true','delete returns one quota');
select is(pg_temp.post(101,'Replacement')->>'ok','true','replacement succeeds');
select is(pg_temp.post(101,'Next')->>'code','daily_limit','replacement fills quota');
create temporary table before_replay as select count(*) n from public.push_outbox where tournament_id=pg_temp.qid(101);
select is(pg_temp.post(101,'Daily 1',1001)->>'replayed','true','deleted replay works at full quota');
select is((select count(*) from public.push_outbox where tournament_id=pg_temp.qid(101)),(select n from before_replay),'deleted replay adds no outbox');
-- No total cap: every one of 35 publish/delete cycles succeeds.
create function pg_temp.cycle(n integer) returns setof text language plpgsql as $$
declare r jsonb; logs bigint; outboxes bigint; begin
 select count(*) into logs from public.operation_log where tournament_id=pg_temp.qid(102);
 select count(*) into outboxes from public.push_outbox where tournament_id=pg_temp.qid(102);
 r:=pg_temp.post(102,'Cycle '||n,2000+n);
 return next is(r->>'ok','true','cycle '||n||' publishes');
 return next is(pg_temp.del(102,(r->>'id')::uuid)->>'ok','true','cycle '||n||' deletes');
 return next is((select count(*) from public.operation_log where tournament_id=pg_temp.qid(102)),logs+2,'cycle '||n||' adds two operation logs');
 return next is((select array_agg(action order by id) from public.operation_log where tournament_id=pg_temp.qid(102) and detail->>'body'='Cycle '||n),array['announce','announce_delete'],'cycle '||n||' logs publish and delete');
 return next is((select count(*) from public.push_outbox where tournament_id=pg_temp.qid(102)),outboxes,'cycle '||n||' net outbox zero');
end; $$;
select pg_temp.cycle(n) from generate_series(1,35)n;
select is((select count(*) from public.announcements where tournament_id=pg_temp.qid(102)),35::bigint,'all 35 deleted rows retained: no total cap');
insert into public.announcements(tournament_id,body,created_by,created_at)
 select pg_temp.qid(103),'Yesterday '||n,pg_temp.qid(1),
 (((statement_timestamp() at time zone 'Asia/Taipei')::date-1)::timestamp+time '23:59') at time zone 'Asia/Taipei' from generate_series(1,10)n;
select is(pg_temp.post(103,'Today')->>'ok','true','yesterday 23:59 does not consume today quota');
insert into public.announcements(tournament_id,body,created_by,created_at)
 select pg_temp.qid(103),'Midnight '||n,pg_temp.qid(1),
 ((statement_timestamp() at time zone 'Asia/Taipei')::date::timestamp) at time zone 'Asia/Taipei' from generate_series(1,9)n;
select is(pg_temp.post(103,'Full today')->>'code','daily_limit','today 00:00 consumes quota');
select is(pg_temp.post(101,'Other owner',null,2)->>'code','not_found','non-owner unchanged');
select is(pg_temp.post(101,'Signed out',null,null)->>'code','not_found','not signed in unchanged');
select is(pg_temp.post(104,'Private')->>'code','not_published','unpublished unchanged');
select * from finish();
rollback;
