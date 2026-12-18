begin;
select no_plan();
-- M42 (#410 P2, 20261120090000_rename_tournament_slug.sql): owner-chosen
-- tournament code, retired codes kept for the original tournament, attempt
-- log and rate limit. Plan: docs/publish-page-410-plan.md §P2 pgTAP list.
--
-- Run ONLY through the rollback runner (the migration is re-runnable, so it is
-- applied inside the same rolled-back transaction whether or not the local DB
-- already has it):
--   bash supabase/tests/rename_tournament_slug.sh

create function pg_temp.qid(n integer) returns uuid language sql immutable as $$
 select ('f4200000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
$$;
-- u = null: an authenticated request without a subject.
create function pg_temp.as_user(u integer) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',case when u is null then '' else pg_temp.qid(u)::text end,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',case when u is null then null else pg_temp.qid(u) end,'role','authenticated')::text,true);
end; $$;
create function pg_temp.rename(u integer, t integer, code text) returns text language plpgsql as $$
declare r text; begin
 perform pg_temp.as_user(u);
 execute 'set local role authenticated';
 r:=public.rename_tournament_slug_v1(pg_temp.qid(t),code);
 execute 'reset role'; return r;
end; $$;
-- Creates a tournament the way the website does: as the user, without an id.
create function pg_temp.create_as(u integer, code text) returns void language plpgsql as $$
begin
 perform pg_temp.as_user(u);
 execute 'set local role authenticated';
 insert into public.tournaments(owner_id,name,public_slug) values(pg_temp.qid(u),'M42 created '||code,code);
 execute 'reset role';
end; $$;
create function pg_temp.slug(t integer) returns text language sql stable as $$
 select public_slug from public.tournaments where id=pg_temp.qid(t);
$$;
create function pg_temp.attempts(t integer) returns text[] language sql stable as $$
 select coalesce(array_agg(result order by id),'{}') from private.slug_rename_attempts where tournament_id=pg_temp.qid(t);
$$;

insert into auth.users(id,email) values
 (pg_temp.qid(1),'m42-owner@example.test'),(pg_temp.qid(2),'m42-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values
 (pg_temp.qid(10),pg_temp.qid(1),'M42 main','m42-tap-alpha'),
 (pg_temp.qid(11),pg_temp.qid(1),'M42 deleted','m42-tap-delta'),
 (pg_temp.qid(12),pg_temp.qid(1),'M42 rate','m42-tap-rate'),
 (pg_temp.qid(13),pg_temp.qid(1),'M42 window','m42-tap-window'),
 (pg_temp.qid(20),pg_temp.qid(2),'M42 other','m42-tap-other');
insert into public.tournaments(id,owner_id,name,public_slug)
 select pg_temp.qid(n),pg_temp.qid(1),'M42 format '||n,'m42-tap-format-'||n from generate_series(30,41)n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id in(pg_temp.qid(10),pg_temp.qid(11));
set local session_replication_role=origin;

-- == Catalog ==================================================================
select ok(prosecdef,'rpc: SECURITY DEFINER') from pg_proc where oid='public.rename_tournament_slug_v1(uuid,text)'::regprocedure;
select ok('search_path=""'=any(proconfig),'rpc: empty search_path') from pg_proc where oid='public.rename_tournament_slug_v1(uuid,text)'::regprocedure;
select is(pg_get_userbyid(proowner),'postgres','rpc: owned by postgres') from pg_proc where oid='public.rename_tournament_slug_v1(uuid,text)'::regprocedure;
select is(prorettype::regtype::text,'text','rpc: returns a text result code') from pg_proc where oid='public.rename_tournament_slug_v1(uuid,text)'::regprocedure;
select is((select array_agg(pg_get_userbyid(a.grantee) order by pg_get_userbyid(a.grantee))
 from pg_proc p cross join lateral aclexplode(p.proacl)a where p.oid='public.rename_tournament_slug_v1(uuid,text)'::regprocedure
 and a.privilege_type='EXECUTE' and a.grantee<>p.proowner),array['authenticated']::name[],'rpc: only authenticated executes apart from owner');
select ok(not has_function_privilege('anon','public.rename_tournament_slug_v1(uuid,text)','execute'),'rpc: anon cannot execute');
select ok(prosecdef and 'search_path=""'=any(proconfig) and pg_get_userbyid(proowner)='postgres','trigger fn: definer, empty search_path, postgres-owned')
 from pg_proc where oid='private.guard_retired_slug()'::regprocedure;
select is((select count(*) from pg_proc p cross join lateral aclexplode(p.proacl)a
 where p.oid in('private.guard_retired_slug()'::regprocedure,'private.lock_slug(text)'::regprocedure) and a.grantee<>p.proowner),0::bigint,
 'trigger fn and lock helper: no EXECUTE for anyone but the owner (PUBLIC included)');
select ok('search_path=""'=any(proconfig),'lock helper: empty search_path') from pg_proc where oid='private.lock_slug(text)'::regprocedure;
select is((select count(*) from pg_class c cross join lateral aclexplode(c.relacl)a
 where c.oid in('private.retired_slugs'::regclass,'private.slug_rename_attempts'::regclass) and a.grantee<>c.relowner),0::bigint,
 'retired and attempt tables: no privilege for anyone but the owner');
select is((select count(*) from pg_constraint where conrelid in('private.retired_slugs'::regclass,'private.slug_rename_attempts'::regclass) and contype='f'),0::bigint,
 'retired and attempt tables: no foreign keys (never cascade away)');
select is((select pg_get_triggerdef(oid) from pg_trigger where tgrelid='public.tournaments'::regclass and tgname='tournaments_guard_retired_slug'),
 'CREATE TRIGGER tournaments_guard_retired_slug BEFORE INSERT OR UPDATE OF public_slug ON public.tournaments FOR EACH ROW EXECUTE FUNCTION private.guard_retired_slug()',
 'trigger: BEFORE INSERT / UPDATE OF public_slug, per row');
select ok(not has_column_privilege('authenticated','public.tournaments','public_slug','update'),'column grant on public_slug stays closed');

-- == Positive control: normal creation is not blocked ========================
select lives_ok($$select pg_temp.create_as(2,'m42-tap-fresh')$$,'other user creates a tournament with a fresh code');
select is((select count(*) from public.tournaments where public_slug='m42-tap-fresh' and owner_id=pg_temp.qid(2)),1::bigint,'fresh code row exists');

-- == Direct column write stays closed ========================================
select throws_ok($$select pg_temp.as_user(1); set local role authenticated; update public.tournaments set public_slug='m42-tap-direct' where id=pg_temp.qid(10)$$,
 '42501',null,'owner cannot update public_slug directly');
select throws_ok($$set local role authenticated; select count(*) from private.slug_rename_attempts$$,'42501',null,'authenticated cannot read the attempt log');
select throws_ok($$set local role authenticated; select count(*) from private.retired_slugs$$,'42501',null,'authenticated cannot read retired codes');

-- == Non-owner and anonymous ==================================================
select is(pg_temp.rename(2,10,'m42-tap-stolen'),'not_found','non-owner gets not_found');
select is(pg_temp.rename(null,10,'m42-tap-stolen'),'not_found','request without subject gets not_found');
select is(pg_temp.rename(1,99,'m42-tap-stolen'),'not_found','missing tournament gets not_found');
select is(pg_temp.slug(10),'m42-tap-alpha','non-owner: code unchanged (0 rows changed)');
select is(pg_temp.attempts(10),'{}'::text[],'non-owner: no attempt recorded');
select is((select count(*) from private.retired_slugs where tournament_id=pg_temp.qid(10)),0::bigint,'non-owner: nothing retired');

-- == Owner renames ============================================================
select is(pg_temp.rename(1,10,'m42-tap-beta'),'ok','owner renames alpha -> beta');
select is(pg_temp.slug(10),'m42-tap-beta','new code stored');
select is((select tournament_id from private.retired_slugs where slug='m42-tap-alpha'),pg_temp.qid(10),'old code retired to this tournament');
set local role anon;
select is((select count(*) from public.get_public_tournament_v1('m42-tap-alpha')),0::bigint,'old code: get_public_tournament_v1 finds nothing');
select is((select id from public.get_public_tournament_v1('m42-tap-beta')),pg_temp.qid(10),'new code: get_public_tournament_v1 finds the tournament');
reset role;
select ok(not private.public_board_topic_ok('board:m42-tap-alpha'),'old code: board topic refused');
select ok(private.public_board_topic_ok('board:m42-tap-beta'),'new code: board topic allowed');

-- == Others cannot take the retired code =====================================
select throws_ok($$select pg_temp.create_as(2,'m42-tap-alpha')$$,'23505','tournament public_slug retired','other INSERT of a retired code: 23505 with exact message');
select is(pg_temp.rename(2,20,'m42-tap-alpha'),'taken','other rename to a retired code: taken');
select is(pg_temp.rename(2,20,'m42-tap-beta'),'taken','other rename to a live code: taken (unique violation)');
select is(pg_temp.slug(20),'m42-tap-other','other tournament unchanged');
select is(pg_temp.attempts(20),array['taken','taken'],'taken attempts are recorded, including the one that raised');
select is((select count(*) from public.tournaments where public_slug='m42-tap-alpha'),0::bigint,'retired code is on no tournament');

-- == Owner may take the code back ============================================
select is(pg_temp.rename(1,10,'m42-tap-alpha'),'ok','original tournament changes back to its old code');
select is(pg_temp.slug(10),'m42-tap-alpha','old code restored');
select is((select tournament_id from private.retired_slugs where slug='m42-tap-alpha'),pg_temp.qid(10),'retired row for the restored code is kept');
select is((select tournament_id from private.retired_slugs where slug='m42-tap-beta'),pg_temp.qid(10),'the code renamed away from is retired too');
select is((select array_agg(row(actor,old_slug,new_slug,result)::text order by id) from private.slug_rename_attempts where tournament_id=pg_temp.qid(10)),
 array[row(pg_temp.qid(1),'m42-tap-alpha','m42-tap-beta','ok')::text,row(pg_temp.qid(1),'m42-tap-beta','m42-tap-alpha','ok')::text],
 'attempt log: actor, old, new, result for every owner attempt');
select ok((select bool_and(attempted_at is not null) from private.slug_rename_attempts where tournament_id=pg_temp.qid(10)),'attempt log: timestamps');
update private.retired_slugs set retired_at=now()-interval '1 day' where slug='m42-tap-alpha';
select is(pg_temp.rename(1,10,'m42-tap-beta'),'ok','renaming away again reuses its own retired code');
select is((select retired_at from private.retired_slugs where slug='m42-tap-alpha'),now(),'renaming away again upserts retired_at');
select is(pg_temp.rename(1,10,'m42-tap-beta'),'unchanged','same code: unchanged');
select is(pg_temp.attempts(10),array['ok','ok','ok','unchanged'],'unchanged is recorded');

-- == Deleted tournament keeps its retired code ===============================
select is(pg_temp.rename(1,11,'m42-tap-gamma'),'ok','tournament 11 renames delta -> gamma');
set local session_replication_role=replica;
update public.tournaments set is_public=false,published_at=null where id=pg_temp.qid(11);
set local session_replication_role=origin;
select lives_ok($$select pg_temp.as_user(1); set local role authenticated; delete from public.tournaments where id=pg_temp.qid(11); reset role$$,'owner deletes the cancelled tournament');
select is((select count(*) from public.tournaments where id=pg_temp.qid(11)),0::bigint,'tournament 11 is gone');
select is((select tournament_id from private.retired_slugs where slug='m42-tap-delta'),pg_temp.qid(11),'retired code survives the deletion');
select throws_ok($$select pg_temp.create_as(2,'m42-tap-delta')$$,'23505','tournament public_slug retired','other INSERT of a deleted tournament''s retired code: blocked');
select is(pg_temp.rename(2,20,'m42-tap-delta'),'taken','other rename to a deleted tournament''s retired code: taken');
select lives_ok($$select pg_temp.create_as(2,'m42-tap-gamma')$$,'the deleted tournament''s current (not retired) code is free again');

-- == Format ===================================================================
select is(pg_temp.rename(1,29+n,code),'invalid','invalid: '||coalesce(code,'null'))
 from (values (1,'------'),(2,'-abcdef'),(3,'abcdef-'),(4,'ab--cd'),(5,'ABCDEF'),(6,'Abcdef'),(7,U&'\FF41\FF42\FF43\FF44\FF45\FF46'),
  (8,'abcde'),(9,repeat('a',65)),(10,'abc def'),(11,null),(12,'abc_def')) as c(n,code);
select is((select count(*) from public.tournaments t join generate_series(30,41)n on t.id=pg_temp.qid(n) where t.public_slug<>'m42-tap-format-'||n),0::bigint,'invalid: no code changed');
select is((select count(*) from private.slug_rename_attempts where tournament_id in(select pg_temp.qid(n) from generate_series(30,41)n) and result='invalid'),12::bigint,'invalid attempts are recorded');
select is((select char_length(new_slug) from private.slug_rename_attempts where tournament_id=pg_temp.qid(38)),65,'65-character input: logged whole (under the cap)');
select is(pg_temp.rename(1,32,repeat('b',100000)),'invalid','100000-character input: invalid (validated in full)');
select is((select new_slug from private.slug_rename_attempts where tournament_id=pg_temp.qid(32) order by id desc limit 1),repeat('b',128),'attempt log keeps only the first 128 characters');
select is(pg_temp.rename(1,33,repeat('c',129)),'invalid','129-character input: invalid');
select is((select char_length(new_slug) from private.slug_rename_attempts where tournament_id=pg_temp.qid(33) order by id desc limit 1),128,'129-character input logged as 128');
select is(pg_temp.rename(1,30,repeat('a',64)),'ok','64 characters accepted');
select is(pg_temp.rename(1,31,'a1-b2c'),'ok','6 characters with an inner hyphen accepted');

-- == Rate limit: 5 attempts per tournament per 24 hours ======================
select is(pg_temp.rename(1,12,'m42-tap-x'),'ok','rate #1: A -> X');
select is(pg_temp.rename(1,12,'m42-tap-rate'),'ok','rate #2: X -> A');
select is(pg_temp.rename(1,12,'m42-tap-other'),'taken','rate #3: taken');
select is(pg_temp.rename(1,12,'bad--code'),'invalid','rate #4: invalid');
select is(pg_temp.rename(1,12,'m42-tap-rate'),'unchanged','rate #5: unchanged');
select is(pg_temp.rename(1,12,'m42-tap-y'),'rate_limited','rate #6: rate_limited');
select is(pg_temp.rename(1,12,'m42-tap-delta'),'rate_limited','rate limit is checked before the retired-code lookup');
select is(pg_temp.slug(12),'m42-tap-rate','rate limited: code unchanged');
select is(pg_temp.attempts(12),array['ok','ok','taken','invalid','unchanged','rate_limited','rate_limited'],'rate limited attempts are recorded');
select is(pg_temp.rename(1,12,'m42-tap-z'),'rate_limited','rate #8: still rate_limited');
select is((select count(*) from private.slug_rename_attempts where tournament_id=pg_temp.qid(12) and result='rate_limited'),3::bigint,'every refused retry is recorded');
-- Move only the 5 counted attempts out of the window; the 3 recent rate_limited rows stay.
update private.slug_rename_attempts set attempted_at=now()-interval '25 hours'
 where tournament_id=pg_temp.qid(12) and result<>'rate_limited';
select is(pg_temp.rename(1,12,'m42-tap-y'),'ok','recent rate_limited retries do not extend the lockout');
select is(pg_temp.rename(1,10,'m42-tap-epsilon'),'ok','the limit is per tournament');
insert into private.slug_rename_attempts(tournament_id,actor,old_slug,new_slug,result,attempted_at)
 select pg_temp.qid(13),pg_temp.qid(1),'m42-tap-window','m42-tap-window-'||n,'ok',now()-interval '25 hours' from generate_series(1,5)n;
select is(pg_temp.rename(1,13,'m42-tap-window-new'),'ok','attempts older than 24 hours do not count');

select * from finish();
rollback;
