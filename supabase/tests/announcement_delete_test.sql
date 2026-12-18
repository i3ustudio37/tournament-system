begin;
select plan(82);
-- M19 (#178 P2): delete_announcement_v1 and the deleted_at filters.
-- Plan: docs/delete-announcement-p2-plan.md §3 items 1-9. Item 10 (down -> up
-- fingerprints) needs the rollback runner: see
-- supabase/tests/announcement_delete_rollback_test.sql.
-- Runs against the shared DB with M19 applied; everything rolls back. Vault
-- secrets are replaced transaction-locally so no dispatch HTTP is queued.

create function pg_temp.del_id(n integer) returns uuid language sql immutable as $$
  select ('f1900000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.request(u integer default 1) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.del_id(u)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.del_id(u),'role','authenticated')::text,true);
  perform set_config('private.schedule_revision_markers','',true);
end;
$$;
create function pg_temp.no_request() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
end;
$$;
create function pg_temp.announce(n integer, content text, u integer default 1)
returns uuid language plpgsql as $$
declare result jsonb;
begin
  perform pg_temp.request(u);
  execute 'set local role authenticated';
  result := public.post_announcement_v1(pg_temp.del_id(100+n),content);
  execute 'reset role';
  if not coalesce((result->>'ok')::boolean,false) then raise exception 'fixture announce failed: %', result; end if;
  return (result->>'id')::uuid;
end;
$$;
-- u = null: authenticated role without a user (not signed in).
create function pg_temp.del(n integer, announcement uuid, u integer default 1)
returns jsonb language plpgsql as $$
declare result jsonb;
begin
  if u is null then perform pg_temp.no_request(); else perform pg_temp.request(u); end if;
  execute 'set local role authenticated';
  result := public.delete_announcement_v1(case when n is null then null else pg_temp.del_id(100+n) end,announcement);
  execute 'reset role';
  return result;
end;
$$;
create function pg_temp.claim(target uuid) returns integer language plpgsql as $$
declare n integer;
begin
  execute 'set local role service_role';
  select count(*)::int into n from public.claim_push_outbox_v1(target);
  execute 'reset role'; return n;
end;
$$;
create function pg_temp.complete(target uuid) returns boolean language plpgsql as $$
declare done boolean;
begin
  execute 'set local role service_role';
  done := public.complete_push_outbox_v1(target);
  execute 'reset role'; return done;
end;
$$;
create function pg_temp.public_ids(n integer) returns uuid[] language plpgsql as $$
declare ids uuid[];
begin
  execute 'set local role anon';
  select coalesce(array_agg(a.id order by a.id),'{}') into ids from public.public_announcements_v1(pg_temp.del_id(100+n)) as a;
  execute 'reset role'; return ids;
end;
$$;
create function pg_temp.outbox_of(announcement uuid) returns uuid language sql stable as $$
  select id from public.push_outbox where announcement_id=announcement;
$$;

delete from vault.secrets where name in ('push_gateway_secret','push_dispatch_secret','push_dispatch_url');
select from vault.create_secret('tap-gateway','push_gateway_secret');
insert into auth.users(id,email) values
  (pg_temp.del_id(1),'del-owner-a@example.test'),(pg_temp.del_id(2),'del-other@example.test'),
  (pg_temp.del_id(3),'del-owner-b@example.test');
-- 101 main (A), 102 other owner (B), 103 daily limit, 104 cancel, 105 cleanup, 106 push filter.
insert into public.tournaments(id,owner_id,name,public_slug)
select pg_temp.del_id(100+n),pg_temp.del_id(case when n=2 then 3 else 1 end),'Delete '||n,'del-ann-tap-'||n
from generate_series(1,6) as n;
set local session_replication_role=replica;
update public.tournaments set is_public=true,published_at=now() where id in (select pg_temp.del_id(100+n) from generate_series(1,6) as n);
set local session_replication_role=origin;
insert into public.push_devices(install_id,secret_hash,expo_token)
values (pg_temp.del_id(900),sha256(convert_to(repeat('A',43),'UTF8')),'ExpoPushToken[del900]');
insert into public.push_subscriptions(install_id,tournament_id)
values (pg_temp.del_id(900),pg_temp.del_id(101)),(pg_temp.del_id(900),pg_temp.del_id(106));

create temporary table ann(label text primary key, id uuid not null);
insert into ann values
  ('a_claimed',pg_temp.announce(1,'A claimed')),
  ('a_unclaimed',pg_temp.announce(1,'A unclaimed')),
  ('a_sent',pg_temp.announce(1,'A sent')),
  ('a_keep',pg_temp.announce(1,'A keep')),
  ('b_other',pg_temp.announce(2,'B other',3));
create function pg_temp.ann(label text) returns uuid language sql stable as $$ select id from ann where ann.label=$1; $$;
create temporary table outbox_ids as select a.label, o.id from ann as a join public.push_outbox as o on o.announcement_id=a.id;

-- 7. ACL (checked first, before any fixture changes).
select ok(not has_function_privilege('anon','public.delete_announcement_v1(uuid,uuid)','EXECUTE'),'ACL: anon cannot execute delete');
select ok(not has_function_privilege('service_role','public.delete_announcement_v1(uuid,uuid)','EXECUTE'),'ACL: service_role cannot execute delete');
select ok(has_function_privilege('authenticated','public.delete_announcement_v1(uuid,uuid)','EXECUTE'),'ACL: authenticated can execute delete');
select ok(p.prosecdef and exists(select 1 from pg_options_to_table(p.proconfig) where option_name='search_path' and option_value in ('','""'))
  and not exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) where grantee=0 and privilege_type='EXECUTE'),
  'ACL: SECURITY DEFINER, empty search_path, no PUBLIC execute: '||f.signature)
from (values ('public.delete_announcement_v1(uuid,uuid)'),('public.public_announcements_v1(uuid)'),
  ('public.push_recipients_v1(uuid,uuid,integer)'),('public.push_message_v1(uuid)'),('public.cleanup_push_v1()')) as f(signature)
join pg_proc as p on p.oid=to_regprocedure(f.signature);
-- Of the five functions M19 creates or replaces, only the public list is anonymous.
select is((select array_agg(f.signature order by f.signature) from (values ('public.delete_announcement_v1(uuid,uuid)'),
  ('public.public_announcements_v1(uuid)'),('public.push_recipients_v1(uuid,uuid,integer)'),('public.push_message_v1(uuid)'),
  ('public.cleanup_push_v1()')) as f(signature) where has_function_privilege('anon',f.signature,'EXECUTE')),
  array['public.public_announcements_v1(uuid)'],'ACL: anon executes only public_announcements_v1 among M19 functions');
select ok(has_function_privilege('authenticated','public.public_announcements_v1(uuid)','EXECUTE')
  and has_function_privilege('service_role','public.push_recipients_v1(uuid,uuid,integer)','EXECUTE')
  and has_function_privilege('service_role','public.push_message_v1(uuid)','EXECUTE')
  and not has_function_privilege('service_role','public.cleanup_push_v1()','EXECUTE')
  and not has_function_privilege('authenticated','public.push_message_v1(uuid)','EXECUTE'),
  'ACL: replaced functions keep their M13 audiences');
select ok(not has_table_privilege(r.role,'public.announcements','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_any_column_privilege(r.role,'public.announcements','SELECT,INSERT,UPDATE,REFERENCES'),
  'ACL: no direct table or column privileges for '||r.role)
from (values ('anon'),('authenticated')) as r(role);
select ok((select relrowsecurity from pg_class where oid='public.announcements'::regclass),'ACL: announcements keeps RLS');
select from pg_temp.request(1);
set local role authenticated;
select throws_ok($$update public.announcements set deleted_at=now()$$,'42501',null,'ACL: authenticated cannot update announcements directly');
select throws_ok($$select deleted_by from public.announcements$$,'42501',null,'ACL: authenticated cannot read deleted_by directly');
reset role;
set local role anon;
select throws_ok($$select id from public.announcements$$,'42501',null,'ACL: anon cannot read announcements directly');
reset role;

-- Push fixture: a_claimed claimed (unsent), a_sent claimed and completed.
select is(pg_temp.claim((select id from outbox_ids where label='a_claimed')),1,'FIXTURE: a_claimed outbox claimed');
select is(pg_temp.claim((select id from outbox_ids where label='a_sent')),1,'FIXTURE: a_sent outbox claimed');
select ok(pg_temp.complete((select id from outbox_ids where label='a_sent')),'FIXTURE: a_sent outbox completed');
select is(cardinality(pg_temp.public_ids(1)),4,'FIXTURE: public list shows four announcements');

-- 2. Refusals all look the same and change nothing.
create temporary table before_refusals as
  select a.id, a.deleted_at, a.deleted_by, (select count(*) from public.push_outbox as o where o.announcement_id=a.id) as outbox
  from public.announcements as a where a.tournament_id in (pg_temp.del_id(101),pg_temp.del_id(102));
select is(pg_temp.del(1,pg_temp.ann('a_keep'),2),'{"ok":false,"code":"not_found"}'::jsonb,'REFUSE: non-owner gets not_found');
select is(pg_temp.del(1,pg_temp.ann('a_keep'),null),'{"ok":false,"code":"not_found"}'::jsonb,'REFUSE: not signed in gets not_found');
select is(pg_temp.del(1,pg_temp.del_id(999),1),'{"ok":false,"code":"not_found"}'::jsonb,'REFUSE: unknown announcement gets not_found');
select is(pg_temp.del(9,pg_temp.ann('a_keep'),1),'{"ok":false,"code":"not_found"}'::jsonb,'REFUSE: unknown tournament gets not_found');
select is(pg_temp.del(null,pg_temp.ann('a_keep'),1),'{"ok":false,"code":"not_found"}'::jsonb,'REFUSE: null tournament gets not_found');
select is(pg_temp.del(1,null,1),'{"ok":false,"code":"not_found"}'::jsonb,'REFUSE: null announcement gets not_found');
select from pg_temp.request(1);
select from set_config('tap.keep_id',pg_temp.ann('a_keep')::text,true);
set local role anon;
select throws_ok(format('select public.delete_announcement_v1(%L,%L)',pg_temp.del_id(101),current_setting('tap.keep_id')),
  '42501',null,'REFUSE: anon cannot call the RPC at all');
reset role;
-- 3. IDOR: own tournament id with another tournament's announcement, both ways.
select is(pg_temp.del(1,pg_temp.ann('b_other'),1),'{"ok":false,"code":"not_found"}'::jsonb,'IDOR: A owner cannot delete B announcement via A tournament');
select is(pg_temp.del(2,pg_temp.ann('a_keep'),3),'{"ok":false,"code":"not_found"}'::jsonb,'IDOR: B owner cannot delete A announcement via B tournament');
select is(pg_temp.del(2,pg_temp.ann('b_other'),1),'{"ok":false,"code":"not_found"}'::jsonb,'IDOR: A owner cannot delete B announcement via B tournament');
select set_eq($$select a.id, a.deleted_at, a.deleted_by, (select count(*) from public.push_outbox as o where o.announcement_id=a.id)
  from public.announcements as a where a.tournament_id in (pg_temp.del_id(101),pg_temp.del_id(102))$$,
  $$select * from before_refusals$$,'REFUSE/IDOR: no announcement or outbox row changed');
select is(cardinality(pg_temp.public_ids(2)),1,'IDOR: B announcement still public');

-- 1. Owner delete.
select is(pg_temp.del(1,pg_temp.ann('a_claimed'),1),'{"ok":true}'::jsonb,'DELETE: owner deletes claimed-unsent announcement');
select is(pg_temp.del(1,pg_temp.ann('a_unclaimed'),1),'{"ok":true}'::jsonb,'DELETE: owner deletes unclaimed announcement');
select is(pg_temp.del(1,pg_temp.ann('a_sent'),1),'{"ok":true}'::jsonb,'DELETE: owner deletes already-sent announcement');
select ok((select deleted_at is not null and deleted_at <= clock_timestamp() and deleted_by=pg_temp.del_id(1)
  from public.announcements where id=pg_temp.ann('a_claimed')),'DELETE: deleted_at and deleted_by recorded');
select is((select count(*)::int from public.announcements where id in (pg_temp.ann('a_claimed'),pg_temp.ann('a_unclaimed'),pg_temp.ann('a_sent'))),3,
  'DELETE: rows are kept (soft delete)');
select is(pg_temp.public_ids(1),array[pg_temp.ann('a_keep')],'DELETE: public list shows only the remaining announcement');
select is((select count(*)::int from public.push_outbox where id=(select id from outbox_ids where label='a_claimed')),0,'DELETE: claimed unsent outbox row removed');
select is((select count(*)::int from public.push_outbox where id=(select id from outbox_ids where label='a_unclaimed')),0,'DELETE: unclaimed outbox row removed');
select is((select count(*)::int from public.push_outbox where id=(select id from outbox_ids where label='a_sent') and sent_at is not null),1,
  'DELETE: sent outbox row kept');
select ok((select deleted_at is null from public.announcements where id=pg_temp.ann('a_keep'))
  and pg_temp.outbox_of(pg_temp.ann('a_keep')) is not null,'DELETE: other announcement and its outbox untouched');
select is(pg_temp.complete((select id from outbox_ids where label='a_claimed')),false,
  'DELETE: complete_push_outbox_v1 returns false for the removed claimed row');

-- 4. Idempotent.
create temporary table first_delete as select deleted_at, deleted_by from public.announcements where id=pg_temp.ann('a_claimed');
select is(pg_temp.del(1,pg_temp.ann('a_claimed'),1),'{"ok":true}'::jsonb,'IDEMPOTENT: second delete returns ok');
select is((select row(deleted_at,deleted_by)::text from public.announcements where id=pg_temp.ann('a_claimed')),
  (select row(deleted_at,deleted_by)::text from first_delete),'IDEMPOTENT: deleted_at and deleted_by unchanged');
select is(pg_temp.del(1,pg_temp.ann('a_claimed'),2),'{"ok":false,"code":"not_found"}'::jsonb,'IDEMPOTENT: non-owner still gets not_found on deleted row');
-- Deleting does not need the tournament to be public any more.
set local session_replication_role=replica;
update public.tournaments set is_public=false where id=pg_temp.del_id(101);
set local session_replication_role=origin;
select is(pg_temp.del(1,pg_temp.ann('a_keep'),1),'{"ok":true}'::jsonb,'DELETE: works after the tournament is made private');
select is((select count(*)::int from public.push_outbox where announcement_id=pg_temp.ann('a_keep')),0,'DELETE: private-tournament delete removes its outbox row');

-- 5. Deleted rows return daily quota (M39).
insert into ann select 'daily_'||n, pg_temp.announce(3,'Daily '||n) from generate_series(1,10) as n;
select is(pg_temp.del(3,pg_temp.ann('daily_'||n),1),'{"ok":true}'::jsonb,'DAILY: delete #'||n) from generate_series(1,3) as n;
select is(cardinality(pg_temp.public_ids(3)),7,'DAILY: seven remain public');
select from pg_temp.request(1);
set local role authenticated;
select is(public.post_announcement_v1(pg_temp.del_id(103),'Replacement '||n)->>'ok','true',
  'DAILY: replacement #'||n||' succeeds') from generate_series(1,3) as n;
reset role;
select is(cardinality(pg_temp.public_ids(3)),10,'DAILY: ten remain public after replacements');
set local role authenticated;
select is(public.post_announcement_v1(pg_temp.del_id(103),'14th'),'{"ok":false,"code":"daily_limit"}'::jsonb,
  'DAILY: next announcement rejected after quota refilled');
reset role;
select is((select count(*)::int from public.announcements where tournament_id=pg_temp.del_id(103)),13,'DAILY: no row written by rejected post');

-- 6. Push readers filter deleted_at (no RPC, outbox row left in place).
insert into ann values ('push_direct',pg_temp.announce(6,'Push direct')),('push_rpc',pg_temp.announce(6,'Push rpc'));
create temporary table push_outbox_ids as select a.label, o.id from ann as a join public.push_outbox as o on o.announcement_id=a.id
  where a.label in ('push_direct','push_rpc');
select is(pg_temp.claim((select id from push_outbox_ids where label='push_direct')),1,'PUSH: direct fixture claimed');
select is(pg_temp.claim((select id from push_outbox_ids where label='push_rpc')),1,'PUSH: rpc fixture claimed');
select is((select count(*)::int from public.push_message_v1((select id from push_outbox_ids where label='push_direct'))),1,
  'PUSH control: message returns the live announcement');
select cmp_ok((select count(*)::int from public.push_recipients_v1((select id from push_outbox_ids where label='push_direct'))),'>=',1,
  'PUSH control: recipients returns at least one device');
update public.announcements set deleted_at=now() where id=pg_temp.ann('push_direct');
select is((select count(*)::int from public.push_outbox where id=(select id from push_outbox_ids where label='push_direct')
  and claimed_at is not null and sent_at is null),1,'PUSH: outbox row left in place, claimed and unsent');
select is((select count(*)::int from public.push_message_v1((select id from push_outbox_ids where label='push_direct'))),0,
  'PUSH: message returns no row for a deleted announcement');
select is((select count(*)::int from public.push_recipients_v1((select id from push_outbox_ids where label='push_direct'))),0,
  'PUSH: recipients returns no row for a deleted announcement');
select is((select count(*)::int from public.push_message_v1((select id from push_outbox_ids where label='push_rpc'))),1,
  'PUSH: sibling announcement message unaffected');
select is(pg_temp.del(6,pg_temp.ann('push_rpc'),1),'{"ok":true}'::jsonb,'PUSH: RPC delete of claimed announcement');
select lives_ok(format('select public.complete_push_outbox_v1(%L)',(select id from push_outbox_ids where label='push_rpc')),
  'PUSH: complete after RPC delete does not raise');
select is(pg_temp.complete((select id from push_outbox_ids where label='push_rpc')),false,'PUSH: complete after RPC delete returns false');
select is((select count(*)::int from public.push_recipients_v1((select id from push_outbox_ids where label='push_rpc'))),0,
  'PUSH: recipients after RPC delete returns no row');

-- 8. Cancelling the tournament still hard-deletes every announcement.
insert into ann values ('cancel_live',pg_temp.announce(4,'Cancel live')),('cancel_deleted',pg_temp.announce(4,'Cancel deleted'));
select is(pg_temp.del(4,pg_temp.ann('cancel_deleted'),1),'{"ok":true}'::jsonb,'CANCEL: soft-delete fixture');
select from pg_temp.request(1);
set local role authenticated;
select is(public.cancel_tournament(pg_temp.del_id(104),(select schedule_revision from public.tournaments where id=pg_temp.del_id(104)),'Delete 4')->'ok',
  'true'::jsonb,'CANCEL: real cancel_tournament succeeds');
reset role;
select is((select count(*)::int from public.announcements where tournament_id=pg_temp.del_id(104)),0,
  'CANCEL: live and soft-deleted announcements both removed');
select is((select count(*)::int from public.push_outbox where tournament_id=pg_temp.del_id(104)),0,'CANCEL: outbox cleared');

-- 9. cleanup_push_v1 removes rows deleted more than 90 days ago (D1=A).
insert into public.announcements(id,tournament_id,body,created_by,created_at,deleted_at,deleted_by) values
  (pg_temp.del_id(951),pg_temp.del_id(105),'Deleted 91 days',pg_temp.del_id(1),now()-interval '120 days',now()-interval '91 days',pg_temp.del_id(1)),
  (pg_temp.del_id(952),pg_temp.del_id(105),'Deleted 89 days',pg_temp.del_id(1),now()-interval '120 days',now()-interval '89 days',pg_temp.del_id(1)),
  (pg_temp.del_id(953),pg_temp.del_id(105),'Never deleted',pg_temp.del_id(1),now()-interval '200 days',null,null),
  (pg_temp.del_id(954),pg_temp.del_id(105),'Deleted today',pg_temp.del_id(1),now()-interval '1 day',now(),pg_temp.del_id(1));
select lives_ok($$select public.cleanup_push_v1()$$,'CLEANUP: runs');
select is((select count(*)::int from public.announcements where id=pg_temp.del_id(951)),0,'CLEANUP: deleted 91 days ago removed');
select is((select count(*)::int from public.announcements where id=pg_temp.del_id(952)),1,'CLEANUP: deleted 89 days ago kept');
select is((select count(*)::int from public.announcements where id=pg_temp.del_id(953)),1,'CLEANUP: old but not deleted kept');
select is((select count(*)::int from public.announcements where id=pg_temp.del_id(954)),1,'CLEANUP: deleted today kept');
select is((select count(*)::int from public.announcements where tournament_id=pg_temp.del_id(103)),13,'CLEANUP: recent deletes elsewhere kept');
select is((select count(*)::int from public.announcements where tournament_id=pg_temp.del_id(102)),1,'CLEANUP: other tournament untouched');
select is((select count(*)::int from public.announcements where tournament_id=pg_temp.del_id(101) and deleted_at is not null),4,
  'CLEANUP: this test''s fresh deletes kept');

select * from finish();
rollback;
