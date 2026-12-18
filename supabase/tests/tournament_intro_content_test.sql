begin;
select no_plan();

create function pg_temp.l2id(n integer) returns uuid language sql immutable as $$
  select ('a2573000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

create temp table intro_grammar (case_name text, input jsonb, expected jsonb);
insert into intro_grammar values
  ('empty document', $fixture${"version":1,"blocks":[]}$fixture$, $expected${"version":1,"blocks":[]}$expected$),
  ('full safe structure', $fixture${"version":1,"blocks":[{"type":"h2","children":[{"type":"text","text":"星芽盃"}]},{"type":"paragraph","children":[{"type":"link","href":"HTTPS://EXAMPLE.ORG:00443?x=1","children":[{"type":"strong","children":[{"type":"text","text":"詳細"}]}]},{"type":"br"}]},{"type":"ul","children":[{"type":"li","children":[{"type":"paragraph","children":[]}]}]},{"type":"table","children":[{"type":"tr","children":[{"type":"th","children":[{"type":"paragraph","children":[]}]}]}]},{"type":"image","assetId":"A2573000-0000-4000-8000-000000000010","alt":"測試"},{"type":"youtube","videoId":"aB_1-234567"}]}$fixture$, $expected${"version":1,"blocks":[{"type":"h2","children":[{"type":"text","text":"星芽盃"}]},{"type":"paragraph","children":[{"type":"link","href":"https://example.org/?x=1","children":[{"type":"strong","children":[{"type":"text","text":"詳細"}]}]},{"type":"br"}]},{"type":"ul","children":[{"type":"li","children":[{"type":"paragraph","children":[]}]}]},{"type":"table","children":[{"type":"tr","children":[{"type":"th","children":[{"type":"paragraph","children":[]}]}]}]},{"type":"image","assetId":"a2573000-0000-4000-8000-000000000010","alt":"測試"},{"type":"youtube","videoId":"aB_1-234567"}]}$expected$),
  ('future version', $fixture${"version":2,"blocks":[]}$fixture$, null),
  ('non-object', $fixture$[]$fixture$, null),
  ('missing blocks', $fixture${"version":1,"other":[]}$fixture$, null),
  ('unknown attribute', $fixture${"version":1,"blocks":[{"type":"paragraph","children":[],"class":"x"}]}$fixture$, null),
  ('unknown node', $fixture${"version":1,"blocks":[{"type":"iframe"}]}$fixture$, null),
  ('no media in cell', $fixture${"version":1,"blocks":[{"type":"table","children":[{"type":"tr","children":[{"type":"td","children":[{"type":"youtube","videoId":"aB_1-234567"}]}]}]}]}$fixture$, null),
  ('wrong image alt type', $fixture${"version":1,"blocks":[{"type":"image","assetId":"a2573000-0000-4000-8000-000000000010","alt":1}]}$fixture$, null),
  ('no URL for video', $fixture${"version":1,"blocks":[{"type":"youtube","videoId":"https://youtu.be/aB_1-234567"}]}$fixture$, null),
  ('no credentials in links', $fixture${"version":1,"blocks":[{"type":"paragraph","children":[{"type":"link","href":"https://user:pass@example.org","children":[{"type":"text","text":"x"}]}]}]}$fixture$, null),
  ('no controls in links', $fixture${"version":1,"blocks":[{"type":"paragraph","children":[{"type":"link","href":"https://exam\nple.org","children":[{"type":"text","text":"x"}]}]}]}$fixture$, null),
  ('no relative links', $fixture${"version":1,"blocks":[{"type":"paragraph","children":[{"type":"link","href":"//example.org","children":[{"type":"text","text":"x"}]}]}]}$fixture$, null),
  ('no malformed percent escapes', $fixture${"version":1,"blocks":[{"type":"paragraph","children":[{"type":"link","href":"https://example.org/%3","children":[{"type":"text","text":"x"}]}]}]}$fixture$, null),
  ('no backslash normalization', $fixture${"version":1,"blocks":[{"type":"paragraph","children":[{"type":"link","href":"https://example.org/\\stuff","children":[{"type":"text","text":"x"}]}]}]}$fixture$, null);
select is(private.clean_intro_content(input), expected, case_name) from intro_grammar;

select is(private.clean_intro_content(jsonb_build_object('version', 1, 'blocks',
  (select jsonb_agg('{"type":"paragraph","children":[]}'::jsonb) from generate_series(1,201)))), null, '201 nodes rejected');
with long_text as (
  select jsonb_build_object('type','text','text',repeat('圖',45000)) as value
), document as (
  select jsonb_build_object('version',1,'blocks',jsonb_build_array(
    jsonb_build_object('type','paragraph','children',jsonb_build_array(value)))) as value from long_text
)
select is(private.clean_intro_content(value), null, 'UTF-8 size cap') from document;
with cells as (
  select jsonb_agg('{"type":"td","children":[{"type":"paragraph","children":[]}]}'::jsonb) as value
  from generate_series(1,13)
), rows as (
  select jsonb_build_array(jsonb_build_object('type','tr','children',value)) as value from cells
), document as (
  select jsonb_build_object('version',1,'blocks',jsonb_build_array(jsonb_build_object('type','table','children',value))) as value from rows
)
select is(private.clean_intro_content(value), null, '13 columns rejected') from document;

insert into auth.users(id) values (pg_temp.l2id(1)), (pg_temp.l2id(2)), (pg_temp.l2id(3));
insert into public.tournaments(id, owner_id, name, public_slug)
values (pg_temp.l2id(10), pg_temp.l2id(1), 'L2 ACL', 'l2-fixture-10'),
  (pg_temp.l2id(11), pg_temp.l2id(2), 'L2 other', 'l2-fixture-11'),
  (pg_temp.l2id(12), pg_temp.l2id(3), 'L2 cascade', 'l2-fixture-12');
insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute)
values (pg_temp.l2id(10), 1, current_date + 7, 540, 1020);

select is((select concat(public::text, ':', file_size_limit, ':', allowed_mime_types::text) from storage.buckets where id = 'tournament-intro-images'),
  'false:1048576:{image/jpeg,image/png,image/webp}', 'bucket is private with exact MIME and size');
select ok((select bool_and(p.proowner = 'postgres'::regrole and p.proconfig = array['search_path=""'])
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (
    p.proname like '%tournament_intro_asset%' or p.proname='save_tournament_intro_content_v1')), 'service and owner functions use explicit owner and empty search path');
select ok(not has_function_privilege('authenticated','public.reserve_tournament_intro_asset_v1(uuid,uuid,uuid,uuid)','execute'), 'browser cannot reserve via gateway-only RPC');
select ok(not has_function_privilege('service_role','public.save_tournament_intro_content_v1(uuid,integer,jsonb)','execute'), 'service cannot use owner save');
select ok(not has_function_privilege('anon','public.get_tournament_intro_asset_media_v1(text,uuid,uuid,uuid)','execute'), 'anonymous cannot obtain media key');
select ok(not has_column_privilege('authenticated','public.tournament_intro_assets','object_key','select'), 'owner cannot obtain object key');
select ok(not has_table_privilege('service_role','public.tournament_intro_assets','insert,update,delete'), 'service direct asset DML revoked');
select ok(not has_table_privilege('service_role','public.tournament_intro_asset_deletes','select,insert,update,delete'), 'service direct queue access revoked');

select is(public.reserve_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(2),pg_temp.l2id(20),pg_temp.l2id(30))->>'code', 'not_owner', 'foreign reservation refused');
select is((select count(*)::integer from public.tournament_intro_assets),0,'foreign attempt writes zero rows');
select is(public.reserve_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(20),pg_temp.l2id(30))->>'assetId', pg_temp.l2id(30)::text, 'reservation allocates asset');
select is(public.reserve_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(20),pg_temp.l2id(31))->>'assetId', pg_temp.l2id(30)::text, 'reservation retry returns original asset');
select is(private.intro_asset_count(pg_temp.l2id(10)),1,'reservation retry has one slot');
select is(public.claim_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(30),pg_temp.l2id(40),repeat('a',64),'image/png',64,4,4)->>'result','write','unique batch claim');
select is(public.claim_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(30),pg_temp.l2id(40),repeat('a',64),'image/png',64,4,4)->>'code','unavailable','in-flight retry cannot write again');
select is(public.claim_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(30),pg_temp.l2id(40),repeat('b',64),'image/png',64,4,4)->>'code','conflict','same batch other digest refused');
select is(public.finalize_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(30),pg_temp.l2id(40),repeat('a',64))->>'code','unavailable','unable to finalize uncertain write');
select ok(not public.report_tournament_intro_asset_write_v1(pg_temp.l2id(10),pg_temp.l2id(30),pg_temp.l2id(41),repeat('a',64),'committed'),'wrong batch has no terminal effect');
select ok(public.report_tournament_intro_asset_write_v1(pg_temp.l2id(10),pg_temp.l2id(30),pg_temp.l2id(40),repeat('a',64),'committed'),'terminal success is recorded');
select is(public.finalize_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(30),pg_temp.l2id(40),repeat('a',64))->>'assetId',pg_temp.l2id(30)::text,'committed batch finalizes');
select is(public.claim_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(30),pg_temp.l2id(40),repeat('a',64),'image/png',64,4,4)->>'result','ready','ready retry returns original result');

create function pg_temp.image_document(asset uuid, copies integer default 1) returns jsonb language sql as $$
  select jsonb_build_object('version',1,'blocks',(select jsonb_agg(jsonb_build_object('type','image','assetId',asset,'alt','例')) from generate_series(1,copies)))
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.l2id(2)::text,true);
select is(public.save_tournament_intro_content_v1(pg_temp.l2id(10),0,pg_temp.image_document(pg_temp.l2id(30)))->>'code','not_owner','nonowner edit denied');
select is(public.count_tournament_intro_assets_v1(pg_temp.l2id(10)),null,'nonowner quota hidden');
select is((select count(id)::integer from public.tournament_intro_assets),0,'nonowner cannot see data through owner field grants');
select set_config('request.jwt.claim.sub',pg_temp.l2id(1)::text,true);
select is((select count(id)::integer from public.tournament_intro_assets),1,'owner sees own rows');
select is(public.save_tournament_intro_content_v1(pg_temp.l2id(10),0,pg_temp.image_document(pg_temp.l2id(999)))->>'code','invalid_asset','nonready and foreign ids denied');
select is(public.save_tournament_intro_content_v1(pg_temp.l2id(10),0,pg_temp.image_document(pg_temp.l2id(30),2))->>'revision','1','content stores duplicate references');
select is(public.set_tournament_intro_public_v1(pg_temp.l2id(10),0,true)->>'code','stale','setting and content share revision');
select is(public.set_tournament_intro_public_v1(pg_temp.l2id(10),1,true)->>'ok','true','published with latest revision');
select is(public.discard_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(30))->>'code','referenced','referenced asset stays usable');
select is(public.save_tournament_intro_content_v1(pg_temp.l2id(10),2,pg_temp.image_document(pg_temp.l2id(30)))->>'revision','3','one duplicate reference removed');
reset role;
select is((select count(*)::integer from public.tournament_intro_asset_deletes),0,'remaining reference prevents deletion');
select is(public.get_tournament_intro_asset_media_v1('l2-fixture-10',null,null,pg_temp.l2id(30))->>'mime','image/png','active public reference authorizes media');
select is(public.get_tournament_intro_asset_media_v1('l2-fixture-11',null,null,pg_temp.l2id(30)),null,'wrong slug denies media');
update public.tournament_intros set hide_at = clock_timestamp() - interval '1 sec' where tournament_id=pg_temp.l2id(10);
select is(public.get_tournament_intro_asset_media_v1('l2-fixture-10',null,null,pg_temp.l2id(30)),null,'automatic deadline denies media');
select is(public.get_tournament_intro_asset_media_v1(null,pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(30))->>'mime','image/png','private owner still authorized');
select is(public.get_tournament_intro_asset_media_v1(null,pg_temp.l2id(10),pg_temp.l2id(2),pg_temp.l2id(30)),null,'foreign owner cannot preview');
update public.tournaments set public_slug = 'l2-renamed' where id = pg_temp.l2id(10);
update public.tournament_intros set hide_at = clock_timestamp() + interval '1 day' where tournament_id=pg_temp.l2id(10);
select is(public.get_tournament_intro_asset_media_v1('l2-fixture-10',null,null,pg_temp.l2id(30)),null,'old code denies immediately');
select is(public.get_tournament_intro_asset_media_v1('l2-renamed',null,null,pg_temp.l2id(30))->>'mime','image/png','new code authorizes');

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.l2id(1)::text,true);
select is(public.save_tournament_intro_content_v1(pg_temp.l2id(10),3,'{"version":1,"blocks":[]}')->>'revision','4','remove final reference');
reset role;
select is(public.get_tournament_intro_asset_media_v1('l2-renamed',null,null,pg_temp.l2id(30)),null,'last reference removal revokes media');
select is(private.intro_asset_count(pg_temp.l2id(10)),1,'queued deletion still occupies exactly one slot');
create temp table first_claim as select * from public.claim_tournament_intro_asset_deletes_v1();
select is((select count(*)::integer from first_claim),1,'only one worker can claim pending job');
select is((select count(*)::integer from public.claim_tournament_intro_asset_deletes_v1()),0,'other worker cannot claim live lease');
select ok(not public.confirm_tournament_intro_asset_delete_v1(tournament_id,asset_id,pg_temp.l2id(999),batch_id,true),'wrong claim cannot confirm') from first_claim;
select ok(public.confirm_tournament_intro_asset_delete_v1(tournament_id,asset_id,claim_id,batch_id,true),'trusted terminal delete releases job') from first_claim;
select is(private.intro_asset_count(pg_temp.l2id(10)),0,'count falls after confirmation');
select is(public.reserve_tournament_intro_asset_v1(pg_temp.l2id(10),pg_temp.l2id(1),pg_temp.l2id(20),pg_temp.l2id(32))->>'code','unavailable','deleted request cannot recycle path');

select public.reserve_tournament_intro_asset_v1(pg_temp.l2id(12),pg_temp.l2id(3),pg_temp.l2id(21),pg_temp.l2id(33));
select public.claim_tournament_intro_asset_v1(pg_temp.l2id(12),pg_temp.l2id(3),pg_temp.l2id(33),pg_temp.l2id(42),repeat('a',64),'image/png',64,4,4);
select throws_ok($$delete from auth.users where id = pg_temp.l2id(3)$$, '42501', 'tournament ownership required',
  'existing deletion guard runs before queue side effects');
select is((select count(*)::integer from public.tournament_intro_asset_deletes where asset_id=pg_temp.l2id(33)), 0,
  'guarded cross-owner cascade leaves queue unchanged');
select set_config('request.jwt.claim.sub','',true);
delete from auth.users where id = pg_temp.l2id(3);
select is((select write_state from public.tournament_intro_asset_deletes where asset_id=pg_temp.l2id(33)), 'in_flight', 'account cascade keeps live batch in independent queue');
update public.tournament_intro_asset_deletes set enqueued_at=clock_timestamp()-interval '25 hours' where asset_id=pg_temp.l2id(33);
create temp table uncertain_claim as select * from public.claim_tournament_intro_asset_deletes_v1();
select is((select status from public.tournament_intro_asset_deletes where asset_id=pg_temp.l2id(33)), 'blocked_uncertain', 'unknown outcome crosses the escalation threshold');
select ok(not public.confirm_tournament_intro_asset_delete_v1(tournament_id,asset_id,claim_id,batch_id,true), 'unknown outcome refuses speculative deletion confirmation') from uncertain_claim;
select ok(public.report_tournament_intro_asset_write_v1(pg_temp.l2id(12),pg_temp.l2id(33),pg_temp.l2id(42),repeat('a',64),'committed'),'exact terminal batch can report after cascade');
select ok(public.confirm_tournament_intro_asset_delete_v1(tournament_id,asset_id,claim_id,batch_id,true), 'same claim can confirm once terminal result arrives') from uncertain_claim;

select * from finish();
rollback;
