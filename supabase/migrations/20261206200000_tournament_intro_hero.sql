-- L3 (#573). Keep these replacements paired with tournament-intro-hero-down.sql.
set local lock_timeout = '5s';

alter table public.tournament_intros add column hero_asset_id uuid
  references public.tournament_intro_assets(id);

create function private.intro_asset_refs(p_content jsonb, p_hero uuid)
returns table (id uuid) language sql immutable security invoker set search_path = '' as $$
  select id from private.intro_asset_refs(p_content)
  union select p_hero where p_hero is not null;
$$;

create function public.set_tournament_intro_hero_v1(p_tournament_id uuid, p_expected_revision integer, p_asset_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare current_intro public.tournament_intros;
declare asset public.tournament_intro_assets;
begin
  if p_tournament_id is null or p_expected_revision is null or p_expected_revision not between 0 and 2147483646 then
    return '{"ok":false,"code":"invalid_payload"}';
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then return '{"ok":false,"code":"not_owner"}'; end if;
  select * into current_intro from public.tournament_intros where tournament_id = p_tournament_id;
  if coalesce(current_intro.revision, 0) <> p_expected_revision then return '{"ok":false,"code":"stale"}'; end if;
  if p_asset_id is not null and not exists (
    select 1 from public.tournament_intro_assets where id = p_asset_id and tournament_id = p_tournament_id and state = 'ready'
  ) then return '{"ok":false,"code":"invalid_asset"}'; end if;

  insert into public.tournament_intros (tournament_id, hero_asset_id, revision)
  values (p_tournament_id, p_asset_id, p_expected_revision + 1)
  on conflict (tournament_id) do update set hero_asset_id = excluded.hero_asset_id,
    revision = excluded.revision, updated_at = excluded.updated_at;

  if current_intro.hero_asset_id is distinct from p_asset_id and not exists (
    select 1 from private.intro_asset_refs(current_intro.content, p_asset_id) where id = current_intro.hero_asset_id
  ) then
    select * into asset from public.tournament_intro_assets where id = current_intro.hero_asset_id
      and tournament_id = p_tournament_id and state = 'ready' for update;
    if found then perform private.queue_intro_asset(asset); end if;
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'revision', p_expected_revision + 1);
end;
$$;

-- Resolve the current code, visibility, and current hero in one SQL snapshot.
create function public.get_public_tournament_intro_og_v1(p_slug text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when intro.hero_asset_id is null then pg_catalog.jsonb_build_object(
    'code', event.public_slug, 'name', event.name,
    'dates', coalesce((select pg_catalog.jsonb_agg(day.day_date order by day.day_date)
      from public.event_days as day where day.tournament_id = event.id), '[]'::jsonb))
    else pg_catalog.jsonb_build_object('code', event.public_slug, 'eventId', event.id,
      'assetId', asset.id, 'key', asset.object_key, 'mime', asset.mime)
    end
  from public.tournaments as event
  join public.tournament_intros as intro on intro.tournament_id = event.id
  left join public.tournament_intro_assets as asset on asset.id = intro.hero_asset_id
    and asset.tournament_id = event.id and asset.state = 'ready'
  cross join lateral private.tournament_intro_state_v1(event.id, pg_catalog.statement_timestamp()) as state
  where p_slug ~ '^[a-z0-9-]{6,64}$' and event.public_slug = p_slug and state."public"
    and (intro.hero_asset_id is null or asset.id is not null);
$$;

-- Installed as a trigger by the maintenance freeze. Existing checked batch
-- reports and delete confirmations retain exactly their state transitions.
create function private.prevent_tournament_intro_hero_rollback_asset_write()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if old.write_state = 'in_flight' and new.write_state in ('committed', 'failed')
      and (pg_catalog.to_jsonb(new) - 'write_state') = (pg_catalog.to_jsonb(old) - 'write_state') then
      return new;
    end if;
    if old.state = 'deleting' and new.state = 'deleted'
      and (pg_catalog.to_jsonb(new) - 'state') = (pg_catalog.to_jsonb(old) - 'state') then
      return new;
    end if;
  end if;
  raise exception using errcode = '55000', message = 'tournament_intro_hero_rollback_guard';
end;
$$;

alter function private.intro_asset_refs(jsonb, uuid) owner to postgres;
revoke all on function private.intro_asset_refs(jsonb, uuid) from public, anon, authenticated, service_role;
alter function public.set_tournament_intro_hero_v1(uuid, integer, uuid) owner to postgres;
revoke all on function public.set_tournament_intro_hero_v1(uuid, integer, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_tournament_intro_hero_v1(uuid, integer, uuid) to authenticated;
alter function public.get_public_tournament_intro_og_v1(text) owner to postgres;
revoke all on function public.get_public_tournament_intro_og_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.get_public_tournament_intro_og_v1(text) to service_role;
alter function private.prevent_tournament_intro_hero_rollback_asset_write() owner to postgres;
revoke all on function private.prevent_tournament_intro_hero_rollback_asset_write() from public, anon, authenticated, service_role;

create function private.tournament_intro_hero_rollback_inventory()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'intros', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(i) order by i.tournament_id) from public.tournament_intros i), '[]'::jsonb),
    'assets', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by a.id) from public.tournament_intro_assets a), '[]'::jsonb),
    'jobs', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(q) order by q.asset_id) from public.tournament_intro_asset_deletes q), '[]'::jsonb),
    'objects', coalesce((select pg_catalog.jsonb_agg(name order by name) from storage.objects where bucket_id = 'tournament-intro-images'), '[]'::jsonb),
    'owners', coalesce((select pg_catalog.jsonb_object_agg(event.id, event.owner_id)
      from public.tournaments as event join public.tournament_intros as intro on intro.tournament_id = event.id), '{}'::jsonb)
  );
$$;

alter function private.tournament_intro_hero_rollback_inventory() owner to postgres;
revoke all on function private.tournament_intro_hero_rollback_inventory() from public, anon, authenticated, service_role;

create or replace function public.save_tournament_intro_content_v1(p_tournament_id uuid, p_expected_revision integer, p_content jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  clean jsonb;
  current_intro public.tournament_intros;
  asset public.tournament_intro_assets;
begin
  if p_tournament_id is null or p_expected_revision is null or p_expected_revision not between 0 and 2147483646 then
    return '{"ok":false,"code":"invalid_payload"}';
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then return '{"ok":false,"code":"not_owner"}'; end if;
  select * into current_intro from public.tournament_intros where tournament_id = p_tournament_id;
  if coalesce(current_intro.revision, 0) <> p_expected_revision then return '{"ok":false,"code":"stale"}'; end if;
  clean := private.clean_intro_content(p_content);
  if clean is null or pg_catalog.octet_length(clean::text) > 131072 then return '{"ok":false,"code":"invalid_payload"}'; end if;
  if exists (
    select 1 from private.intro_asset_refs(clean) as ref
    where not exists (select 1 from public.tournament_intro_assets
      where id = ref.id and tournament_id = p_tournament_id and state = 'ready')
  ) then return '{"ok":false,"code":"invalid_asset"}'; end if;

  insert into public.tournament_intros (tournament_id, content, revision)
  values (p_tournament_id, clean, p_expected_revision + 1)
  on conflict (tournament_id) do update set content = excluded.content, revision = excluded.revision, updated_at = excluded.updated_at;

  for asset in
    select a.* from public.tournament_intro_assets as a
    where a.tournament_id = p_tournament_id and a.state = 'ready' and a.id in (
      select id from private.intro_asset_refs(current_intro.content, current_intro.hero_asset_id)
      except select id from private.intro_asset_refs(clean, current_intro.hero_asset_id)
    ) order by a.id for update
  loop
    perform private.queue_intro_asset(asset);
  end loop;
  return pg_catalog.jsonb_build_object('ok', true, 'revision', p_expected_revision + 1);
end;
$$;

create or replace function public.discard_tournament_intro_asset_v1(p_tournament_id uuid, p_asset_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare asset public.tournament_intro_assets;
begin
  if not private.lock_owned_tournament(p_tournament_id) then return '{"code":"not_owner"}'; end if;
  select * into asset from public.tournament_intro_assets
    where tournament_id = p_tournament_id and id = p_asset_id for update;
  if not found then return '{"code":"unavailable"}'; end if;
  if exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content, intro.hero_asset_id) as ref
    where intro.tournament_id = p_tournament_id and ref.id = p_asset_id) then return '{"code":"referenced"}'; end if;
  perform private.queue_intro_asset(asset);
  return pg_catalog.jsonb_build_object('count', private.intro_asset_count(p_tournament_id));
end;
$$;

create or replace function public.get_tournament_intro_asset_media_v1(p_slug text, p_event uuid, p_owner uuid, p_asset uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('key', asset.object_key, 'mime', asset.mime)
  from public.tournament_intro_assets as asset
  join public.tournaments as event on event.id = asset.tournament_id
  where asset.id = p_asset and asset.state = 'ready' and (
    (p_owner is not null and p_slug is null and event.id = p_event and event.owner_id = p_owner)
    or (p_owner is null and p_event is null and event.public_slug = p_slug
      and exists (select 1 from private.tournament_intro_state_v1(event.id, pg_catalog.statement_timestamp()) where "public")
      and exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content, intro.hero_asset_id) as ref
        where intro.tournament_id = event.id and ref.id = p_asset))
  );
$$;

create or replace function public.claim_tournament_intro_asset_deletes_v1()
returns table (asset_id uuid, tournament_id uuid, object_key text, batch_id uuid, digest text, write_state text, claim_id uuid)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare candidate record;
declare asset public.tournament_intro_assets;
declare claimed integer := 0;
begin
  -- Serialize with reservation, content edits and tournament deletion. The
  -- nonblocking lock keeps global workers from holding cross-event wait cycles.
  if pg_catalog.to_regclass('private.tournament_intro_content_rollback_acl') is null then
    for candidate in select a.id, a.tournament_id from public.tournament_intro_assets as a
      where a.state in ('pending', 'ready') and a.expires_at <= pg_catalog.clock_timestamp()
        and not exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content, intro.hero_asset_id) as ref
          where intro.tournament_id = a.tournament_id and ref.id = a.id)
      order by a.expires_at, a.id limit 20
    loop
      if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(candidate.tournament_id::text, 684033561924879125::bigint)) then continue; end if;
      select a.* into asset from public.tournament_intro_assets as a where a.id = candidate.id
        and a.state in ('pending', 'ready') and a.expires_at <= pg_catalog.clock_timestamp()
        and not exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content, intro.hero_asset_id) as ref
          where intro.tournament_id = a.tournament_id and ref.id = a.id) for update;
      if found then perform private.queue_intro_asset(asset); end if;
    end loop;
  end if;

  for candidate in select q.asset_id, q.tournament_id from public.tournament_intro_asset_deletes as q
    where q.next_attempt <= pg_catalog.clock_timestamp()
      and (q.claim_until is null or q.claim_until <= pg_catalog.clock_timestamp())
    order by q.next_attempt, q.asset_id limit 40
  loop
    if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(candidate.tournament_id::text, 684033561924879125::bigint)) then continue; end if;
    return query update public.tournament_intro_asset_deletes as q set
      claim_id = pg_catalog.gen_random_uuid(), claim_until = pg_catalog.clock_timestamp() + interval '10 minutes',
      attempts = q.attempts + 1,
      status = case when q.write_state = 'in_flight' and q.enqueued_at < pg_catalog.clock_timestamp() - interval '24 hours'
        then 'blocked_uncertain' else 'pending' end
    where q.asset_id = candidate.asset_id and q.next_attempt <= pg_catalog.clock_timestamp()
      and (q.claim_until is null or q.claim_until <= pg_catalog.clock_timestamp())
    returning q.asset_id, q.tournament_id, q.object_key, q.batch_id, q.digest, q.write_state, q.claim_id;
    if found then claimed := claimed + 1; end if;
    exit when claimed = 20;
  end loop;
end;
$$;

create or replace function private.tournament_intro_payload_v1(p_tournament_id uuid, p_now timestamptz)
returns table (payload jsonb, registration_hidden boolean)
language sql stable security invoker set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'code', event.public_slug, 'name', event.name, 'venue', event.venue,
    'dates', coalesce((select pg_catalog.jsonb_agg(day.day_date order by day.day_date)
      from public.event_days as day where day.tournament_id = event.id), '[]'::jsonb),
    'divisionNames', coalesce((select pg_catalog.jsonb_agg(division.name order by division.division_order, division.id)
      from public.divisions as division where division.tournament_id = event.id), '[]'::jsonb),
    'units', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'supervisor', event.units -> 'supervisor', 'host', event.units -> 'host',
      'executor', event.units -> 'executor', 'coHost', event.units -> 'coHost', 'sponsor', event.units -> 'sponsor')),
    'registration', pg_catalog.jsonb_build_object(
      'opensAt', rules.registration_opens_at, 'opensImmediately', rules.registration_opens_immediately,
      'closesAt', rules.registration_closes_at, 'url', rules.registration_url, 'entryFee', rules.entry_fee,
      'contacts', case when visibility.hidden then '[]'::jsonb else coalesce((
        select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'name', item.contact ->> 'name', 'phone', item.contact ->> 'phone', 'email', item.contact ->> 'email')
          order by item.position)
        from pg_catalog.jsonb_array_elements(rules.contacts) with ordinality as item(contact, position)
        where pg_catalog.jsonb_typeof(item.contact -> 'name') = 'string'
      ), '[]'::jsonb) end,
      'phase', state.phase, 'open', state.registration_open),
    'rulesPublic', state.rules_public, 'schedulePublished', state.schedule_published,
    'hideAt', intro.hide_at, 'indexable', state.indexable,
    'heroAssetId', intro.hero_asset_id,
    'content', coalesce(intro.content, '{"version":1,"blocks":[]}'::jsonb)
  ), visibility.hidden
  from public.tournaments as event
  left join public.tournament_intros as intro on intro.tournament_id = event.id
  left join public.tournament_rules as rules on rules.tournament_id = event.id
  cross join lateral private.tournament_intro_state_v1(event.id, p_now) as state
  cross join lateral (
    select not exists (
      select 1 from pg_catalog.jsonb_array_elements(private.rules_visible_sections_v1(rules.sections)) as visible(section)
      where visible.section ->> 'key' = 'registration'
    ) as hidden
  ) as visibility
  where event.id = p_tournament_id;
$$;

notify pgrst, 'reload schema';
