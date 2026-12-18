begin;
select no_plan();

create function pg_temp.hero_id(n integer) returns uuid language sql immutable as $$
  select ('a3573000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.hero(event_number integer, revision integer, asset_number integer) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  if to_regprocedure('public.set_tournament_intro_hero_v1(uuid,integer,uuid)') is null then return null; end if;
  execute 'select public.set_tournament_intro_hero_v1($1,$2,$3)' into result
    using pg_temp.hero_id(event_number), revision, pg_temp.hero_id(asset_number);
  return result;
end;
$$;

create function pg_temp.og(code text) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  if to_regprocedure('public.get_public_tournament_intro_og_v1(text)') is null then return null; end if;
  execute 'select public.get_public_tournament_intro_og_v1($1)' into result using code;
  return result;
end;
$$;

create function pg_temp.reserve(event_number integer, owner_number integer, asset_number integer) returns jsonb language sql as $$
  select public.reserve_tournament_intro_asset_v1(pg_temp.hero_id(event_number), pg_temp.hero_id(owner_number),
    pg_temp.hero_id(asset_number + 1000), pg_temp.hero_id(asset_number));
$$;

create function pg_temp.ready(event_number integer, owner_number integer, asset_number integer) returns void language plpgsql as $$
declare event_id uuid := pg_temp.hero_id(event_number);
declare owner_id uuid := pg_temp.hero_id(owner_number);
declare asset_id uuid := pg_temp.hero_id(asset_number);
declare batch_id uuid := pg_temp.hero_id(asset_number + 2000);
begin
  perform pg_temp.reserve(event_number, owner_number, asset_number);
  perform public.claim_tournament_intro_asset_v1(event_id, owner_id, asset_id, batch_id, repeat('a', 64), 'image/png', 100, 4, 4);
  perform public.report_tournament_intro_asset_write_v1(event_id, asset_id, batch_id, repeat('a', 64), 'committed');
  perform public.finalize_tournament_intro_asset_v1(event_id, owner_id, asset_id, batch_id, repeat('a', 64));
end;
$$;

insert into auth.users(id) values (pg_temp.hero_id(1)), (pg_temp.hero_id(2));
insert into public.tournaments(id, owner_id, name, public_slug) values
  (pg_temp.hero_id(10), pg_temp.hero_id(1), '主視覺驗收', 'hero-fixture-a'),
  (pg_temp.hero_id(11), pg_temp.hero_id(2), '另一場賽事', 'hero-fixture-b');
insert into public.event_days(tournament_id, day_order, day_date, start_minute, end_minute) values
  (pg_temp.hero_id(10), 1, current_date + 7, 540, 1020), (pg_temp.hero_id(10), 2, current_date + 9, 540, 1020);

select has_column('public', 'tournament_intros', 'hero_asset_id', 'hero has an explicit column');
select ok(coalesce(has_function_privilege('authenticated', to_regprocedure('public.set_tournament_intro_hero_v1(uuid,integer,uuid)'), 'execute'), false), 'owner role can set hero');
select ok(coalesce(not has_function_privilege('anon', to_regprocedure('public.set_tournament_intro_hero_v1(uuid,integer,uuid)'), 'execute'), false), 'anonymous cannot set hero');
select ok(coalesce(not has_function_privilege('service_role', to_regprocedure('public.set_tournament_intro_hero_v1(uuid,integer,uuid)'), 'execute'), false), 'Edge cannot set hero as service role');
select ok(coalesce(has_function_privilege('service_role', to_regprocedure('public.get_public_tournament_intro_og_v1(text)'), 'execute'), false), 'Edge can read OG projection');
select ok(coalesce(not has_function_privilege('anon', to_regprocedure('public.get_public_tournament_intro_og_v1(text)'), 'execute'), false), 'anonymous cannot read private OG key');
select ok(coalesce(not has_function_privilege('authenticated', to_regprocedure('public.get_public_tournament_intro_og_v1(text)'), 'execute'), false), 'authenticated cannot read private OG key');

do $$ begin
  perform pg_temp.ready(10, 1, 20);
  perform pg_temp.ready(10, 1, 21);
  perform pg_temp.ready(11, 2, 22);
  perform pg_temp.reserve(10, 1, n) from generate_series(23, 40) as n;
end; $$;
select is(private.intro_asset_count(pg_temp.hero_id(10)), 20, 'ready and pending share the 20 slots');
select is(pg_temp.reserve(10, 1, 41)->>'code', 'full', 'no twenty-first upload for a replacement');

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.hero_id(2)::text, true);
select is(pg_temp.hero(10, 0, 20)->>'code', 'not_owner', 'non-owner cannot attach a hero');
select set_config('request.jwt.claim.sub', pg_temp.hero_id(1)::text, true);
select is(pg_temp.hero(10, 0, 22)->>'code', 'invalid_asset', 'cross-event hero rejected');
select is(pg_temp.hero(10, 0, 23)->>'code', 'invalid_asset', 'pending hero rejected');
select is(pg_temp.hero(10, 0, 20)->>'revision', '1', 'attach advances revision');
select is(pg_temp.hero(10, 0, 21)->>'code', 'stale', 'replacement with stale revision rejected');
select is(public.get_tournament_intro_preview_v1(pg_temp.hero_id(10)) #>> '{intro,heroAssetId}', pg_temp.hero_id(20)::text, 'owner preview still has original hero');
select is(public.set_tournament_intro_public_v1(pg_temp.hero_id(10), 0, true)->>'code', 'stale', 'publication shares revision');
select is(public.set_tournament_intro_public_v1(pg_temp.hero_id(10), 1, true)->>'revision', '2', 'publish introduction with scores still private');
reset role;

select is(public.get_public_tournament_intro_v1('hero-fixture-a')->>'schedulePublished', 'false', 'scores remain private');
select is(public.get_public_tournament_intro_v1('hero-fixture-a')->>'heroAssetId', pg_temp.hero_id(20)::text, 'public introduction exposes only the hero ID');
select is(pg_temp.og('hero-fixture-a')->>'assetId', pg_temp.hero_id(20)::text, 'OG uses currently attached hero');
select is(pg_temp.og('hero-fixture-b'), null, 'private introduction has no OG projection');
select is(public.get_tournament_intro_asset_media_v1('hero-fixture-a', null, null, pg_temp.hero_id(20))->>'mime', 'image/png', 'hero-only public media authorized');
update public.tournament_intro_assets set expires_at = now() - interval '25 hours' where id = pg_temp.hero_id(20);
select is((select count(*)::integer from public.claim_tournament_intro_asset_deletes_v1()), 0, 'hero-only image survives expiry cleanup');

set local role authenticated;
select is(public.discard_tournament_intro_asset_v1(pg_temp.hero_id(10), pg_temp.hero_id(20))->>'code', 'referenced', 'discard preserves a hero-only image');
select is(public.save_tournament_intro_content_v1(pg_temp.hero_id(10), 2, jsonb_build_object('version', 1, 'blocks',
  jsonb_build_array(jsonb_build_object('type','image','assetId',pg_temp.hero_id(20),'alt','測試'))))->>'revision', '3', 'reuse same image in content');
select is(pg_temp.hero(10, 3, 21)->>'revision', '4', 'replace hero while previous image is in content');
reset role;
select is(pg_temp.og('hero-fixture-a')->>'assetId', pg_temp.hero_id(21)::text, 'OG switches to the new hero');
select is(public.get_tournament_intro_asset_media_v1('hero-fixture-a', null, null, pg_temp.hero_id(20))->>'mime', 'image/png', 'old hero still serves through its content reference');

set local role authenticated;
select is(public.save_tournament_intro_content_v1(pg_temp.hero_id(10), 4, '{"version":1,"blocks":[]}')->>'revision', '5', 'remove last use of previous hero');
select is(pg_temp.hero(10, 5, null)->>'revision', '6', 'clear current hero');
reset role;
select is((select count(*)::integer from public.tournament_intro_asset_deletes where tournament_id=pg_temp.hero_id(10)), 2, 'both final references went to the durable queue');
select is(private.intro_asset_count(pg_temp.hero_id(10)), 20, 'unconfirmed deletions still occupy slots');
select is(pg_temp.og('hero-fixture-a')->>'name', '主視覺驗收', 'public introduction has default artwork data');
select is(pg_temp.og('hero-fixture-a')->>'key', null, 'default artwork never receives a Storage key');
update public.tournaments set public_slug='hero-fixture-new' where id=pg_temp.hero_id(10);
select is(pg_temp.og('hero-fixture-a'), null, 'old code does not authorize OG');
select is(pg_temp.og('hero-fixture-new')->>'code', 'hero-fixture-new', 'new code authorizes OG');
update public.tournament_intros set hide_at=now()-interval '1 second' where tournament_id=pg_temp.hero_id(10);
select is(pg_temp.og('hero-fixture-new'), null, 'automatic hiding denies OG');

select * from finish();
rollback;
