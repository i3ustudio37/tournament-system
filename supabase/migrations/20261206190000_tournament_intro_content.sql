-- L2 (#573). Storage must be running when applying or reverting this migration.
set local lock_timeout = '5s';

alter table public.tournament_intros add column content jsonb not null
  default '{"version":1,"blocks":[]}'::jsonb
  check (pg_catalog.jsonb_typeof(content) = 'object' and pg_catalog.octet_length(content::text) <= 131072);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tournament-intro-images', 'tournament-intro-images', false, 1048576,
        array['image/jpeg', 'image/png', 'image/webp']);

-- The restrictive policies also protect this bucket from future permissive policies.
create policy tournament_intro_images_private_objects on storage.objects as restrictive
  for all to anon, authenticated using (bucket_id <> 'tournament-intro-images')
  with check (bucket_id <> 'tournament-intro-images');
create policy tournament_intro_images_private_bucket on storage.buckets as restrictive
  for all to anon, authenticated using (id <> 'tournament-intro-images')
  with check (id <> 'tournament-intro-images');

create table public.tournament_intro_assets (
  id uuid primary key,
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  owner_id uuid not null,
  request_id uuid not null,
  object_key text unique,
  mime text check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  bytes integer check (bytes between 1 and 1048576),
  width integer check (width between 1 and 1600),
  height integer check (height between 1 and 1600),
  state text not null default 'pending' check (state in ('pending', 'ready', 'deleting', 'deleted')),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at timestamptz not null default pg_catalog.clock_timestamp() + interval '15 minutes',
  batch_id uuid unique,
  digest text check (digest ~ '^[a-f0-9]{64}$'),
  write_state text not null default 'unstarted' check (write_state in ('unstarted', 'in_flight', 'committed', 'failed')),
  unique (tournament_id, owner_id, request_id)
);
create index tournament_intro_assets_active on public.tournament_intro_assets (tournament_id, id)
  where state <> 'deleted';
create index tournament_intro_assets_expiry on public.tournament_intro_assets (expires_at, id)
  where state in ('pending', 'ready');

create table public.tournament_intro_asset_deletes (
  asset_id uuid primary key,
  tournament_id uuid not null,
  object_key text unique,
  batch_id uuid,
  digest text,
  write_state text not null check (write_state in ('unstarted', 'in_flight', 'committed', 'failed')),
  enqueued_at timestamptz not null default pg_catalog.clock_timestamp(),
  next_attempt timestamptz not null default pg_catalog.clock_timestamp(),
  claim_id uuid,
  claim_until timestamptz,
  attempts integer not null default 0,
  status text not null default 'pending' check (status in ('pending', 'blocked_uncertain'))
);
create index tournament_intro_asset_deletes_due on public.tournament_intro_asset_deletes (next_attempt, asset_id);
create index tournament_intro_asset_deletes_event on public.tournament_intro_asset_deletes (tournament_id);

alter table public.tournament_intro_assets enable row level security;
alter table public.tournament_intro_asset_deletes enable row level security;
revoke all on table public.tournament_intro_assets, public.tournament_intro_asset_deletes
  from public, anon, authenticated, service_role;
grant select (id, tournament_id, mime, bytes, width, height, state, expires_at, created_at)
  on public.tournament_intro_assets to authenticated;
create policy tournament_intro_assets_owner_select on public.tournament_intro_assets
  for select to authenticated using (private.owns_tournament(tournament_id));

create function private.lock_intro_asset_tournament(p_event uuid)
returns void language sql volatile security invoker set search_path = '' as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_event::text, 684033561924879125::bigint));
$$;

create function private.lock_intro_asset_owner(p_event uuid, p_owner uuid)
returns boolean language plpgsql volatile security invoker set search_path = '' as $$
begin
  if not exists (select 1 from public.tournaments where id = p_event and owner_id = p_owner) then return false; end if;
  perform private.lock_intro_asset_tournament(p_event);
  return exists (select 1 from public.tournaments where id = p_event and owner_id = p_owner);
end;
$$;

create function private.intro_asset_count(p_event uuid)
returns integer language sql stable security invoker set search_path = '' as $$
  select count(*)::integer from (
    select id from public.tournament_intro_assets where tournament_id = p_event and state <> 'deleted'
    union
    select asset_id from public.tournament_intro_asset_deletes where tournament_id = p_event
  ) as occupied;
$$;

create function public.count_tournament_intro_assets_v1(p_tournament_id uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select private.intro_asset_count(p_tournament_id) where private.owns_tournament(p_tournament_id);
$$;

create function private.queue_intro_asset(p_asset public.tournament_intro_assets)
returns void language plpgsql volatile security invoker set search_path = '' as $$
begin
  if p_asset.state not in ('pending', 'ready') then return; end if;
  update public.tournament_intro_assets set state = 'deleting' where id = p_asset.id;
  insert into public.tournament_intro_asset_deletes (asset_id, tournament_id, object_key, batch_id, digest, write_state)
  values (p_asset.id, p_asset.tournament_id, p_asset.object_key, p_asset.batch_id, p_asset.digest, p_asset.write_state);
end;
$$;

create function private.queue_deleted_tournament_intro_assets()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare asset public.tournament_intro_assets;
begin
  perform private.lock_intro_asset_tournament(old.id);
  for asset in select * from public.tournament_intro_assets where tournament_id = old.id
    and state in ('pending', 'ready') order by id for update
  loop
    perform private.queue_intro_asset(asset);
  end loop;
  return old;
end;
$$;

create trigger tournaments_z_intro_asset_delete before delete on public.tournaments
  for each row execute function private.queue_deleted_tournament_intro_assets();

create function public.reserve_tournament_intro_asset_v1(p_event uuid, p_owner uuid, p_request uuid, p_asset uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare asset public.tournament_intro_assets;
begin
  if p_request is null or p_asset is null then return '{"code":"invalid"}'; end if;
  if not private.lock_intro_asset_owner(p_event, p_owner) then return '{"code":"not_owner"}'; end if;
  select * into asset from public.tournament_intro_assets
    where tournament_id = p_event and owner_id = p_owner and request_id = p_request for update;
  if found then
    if asset.state not in ('pending', 'ready') or
       (asset.state = 'pending' and asset.expires_at <= pg_catalog.clock_timestamp()) then
      return '{"code":"unavailable"}';
    end if;
  else
    if private.intro_asset_count(p_event) >= 20 then return '{"code":"full"}'; end if;
    insert into public.tournament_intro_assets (id, tournament_id, owner_id, request_id)
    values (p_asset, p_event, p_owner, p_request) returning * into asset;
  end if;
  return pg_catalog.jsonb_build_object('assetId', asset.id, 'count', private.intro_asset_count(p_event));
end;
$$;

create function public.claim_tournament_intro_asset_v1(
  p_event uuid, p_owner uuid, p_asset uuid, p_batch uuid, p_digest text,
  p_mime text, p_bytes integer, p_width integer, p_height integer
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  asset public.tournament_intro_assets;
  extension text := case p_mime when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/webp' then 'webp' end;
begin
  if p_batch is null or p_digest is null or p_digest !~ '^[a-f0-9]{64}$' or extension is null
    or p_bytes is null or p_bytes not between 1 and 1048576 or p_width is null or p_width not between 1 and 1600
    or p_height is null or p_height not between 1 and 1600 then return '{"code":"invalid"}'; end if;
  if not private.lock_intro_asset_owner(p_event, p_owner) then return '{"code":"not_owner"}'; end if;
  select * into asset from public.tournament_intro_assets
    where id = p_asset and tournament_id = p_event and owner_id = p_owner for update;
  if not found or asset.state not in ('pending', 'ready') then return '{"code":"unavailable"}'; end if;
  if asset.state = 'pending' and asset.expires_at <= pg_catalog.clock_timestamp() then return '{"code":"unavailable"}'; end if;
  if asset.batch_id is not null then
    if (asset.batch_id, asset.digest, asset.mime, asset.bytes, asset.width, asset.height)
        is distinct from (p_batch, p_digest, p_mime, p_bytes, p_width, p_height) then return '{"code":"conflict"}'; end if;
    if asset.state = 'ready' then return '{"result":"ready"}'; end if;
    if asset.write_state = 'committed' then return '{"result":"committed"}'; end if;
    return '{"code":"unavailable"}';
  end if;
  update public.tournament_intro_assets
    set batch_id = p_batch, digest = p_digest, mime = p_mime, bytes = p_bytes, width = p_width, height = p_height,
      write_state = 'in_flight', object_key = 'tournaments/' || p_event || '/' || p_asset || '.' || extension
    where id = p_asset returning * into asset;
  return pg_catalog.jsonb_build_object('result', 'write', 'key', asset.object_key);
end;
$$;

-- Only a terminal Storage result for this exact batch may advance write_state.
-- The independent queue lets a running batch report after ownership or the event is gone.
create function public.report_tournament_intro_asset_write_v1(
  p_event uuid, p_asset uuid, p_batch uuid, p_digest text, p_result text
)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare asset public.tournament_intro_assets;
declare job public.tournament_intro_asset_deletes;
begin
  if p_batch is null or p_digest is null or p_result is null or p_result not in ('committed', 'failed') then return false; end if;
  perform private.lock_intro_asset_tournament(p_event);
  select * into asset from public.tournament_intro_assets where id = p_asset and tournament_id = p_event for update;
  select * into job from public.tournament_intro_asset_deletes where asset_id = p_asset and tournament_id = p_event for update;
  if job.asset_id is not null then
    if (job.batch_id, job.digest) is distinct from (p_batch, p_digest) then return false; end if;
    if job.write_state = p_result then return true; end if;
    if job.write_state <> 'in_flight' then return false; end if;
    update public.tournament_intro_asset_deletes
      set write_state = p_result, next_attempt = pg_catalog.clock_timestamp(), status = 'pending'
      where asset_id = p_asset;
  else
    if asset.id is null or (asset.batch_id, asset.digest) is distinct from (p_batch, p_digest) then return false; end if;
    if asset.write_state = p_result then return true; end if;
    if asset.write_state <> 'in_flight' then return false; end if;
  end if;
  update public.tournament_intro_assets set write_state = p_result where id = asset.id;
  return true;
end;
$$;

create function public.finalize_tournament_intro_asset_v1(
  p_event uuid, p_owner uuid, p_asset uuid, p_batch uuid, p_digest text
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare asset public.tournament_intro_assets;
begin
  if p_batch is null or p_digest is null then return '{"code":"invalid"}'; end if;
  if not private.lock_intro_asset_owner(p_event, p_owner) then return '{"code":"not_owner"}'; end if;
  select * into asset from public.tournament_intro_assets
    where id = p_asset and tournament_id = p_event and owner_id = p_owner for update;
  if not found or (asset.batch_id, asset.digest) is distinct from (p_batch, p_digest)
    or asset.write_state <> 'committed' or asset.state not in ('pending', 'ready') then return '{"code":"unavailable"}'; end if;
  if asset.state = 'pending' then
    if asset.expires_at <= pg_catalog.clock_timestamp() then return '{"code":"unavailable"}'; end if;
    update public.tournament_intro_assets set state = 'ready', expires_at = pg_catalog.clock_timestamp() + interval '24 hours'
      where id = p_asset;
  end if;
  return pg_catalog.jsonb_build_object('assetId', p_asset, 'count', private.intro_asset_count(p_event));
end;
$$;

-- Version 1 is a typed tree with context-specific children. Keep this grammar
-- in sync with src/lib/intro/content.ts and the shared validation fixtures.
create function private.normalize_intro_https_url(p_url text)
returns text language plpgsql immutable security invoker set search_path = '' as $$
declare
  parts text[];
  host text;
  port text;
  suffix text;
begin
  if pg_catalog.octet_length(p_url) > 2048 or p_url collate "C" !~ '^[!-~]+$'
      or p_url ~ '[\\<>"`{}|^]' or p_url ~ '%([^0-9a-fA-F]|[0-9a-fA-F]([^0-9a-fA-F]|$)|$)' then return null; end if;
  parts := pg_catalog.regexp_match(p_url, '^https://(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?([/?#].*)?$', 'i');
  if parts is null then return null; end if;
  host := pg_catalog.lower(parts[1]);
  port := coalesce(pg_catalog.substr(parts[2], 2), '443');
  if port::integer > 65535 then return null; end if;
  if pg_catalog.left(host, 1) = '[' then
    if pg_catalog.family(pg_catalog.substr(host, 2, pg_catalog.length(host) - 2)::inet) <> 6 then return null; end if;
  elsif pg_catalog.length(host) > 254 or host !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.?$' then
    return null;
  elsif host ~ '(^|\.)([0-9]+|0x[0-9a-f]*)\.?$' then
    -- Require dotted decimal for numeric URL hosts. The editor emits canonical IPv4.
    if host !~ '^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$' then return null; end if;
    if exists (select 1 from pg_catalog.unnest(pg_catalog.string_to_array(host, '.')) as octet where octet::integer > 255) then return null; end if;
  end if;
  suffix := coalesce(parts[3], '/');
  if pg_catalog.left(suffix, 1) <> '/' then suffix := '/' || suffix; end if;
  return 'https://' || host || case when port::integer = 443 then '' else ':' || port::integer::text end || suffix;
exception when invalid_text_representation then return null;
end;
$$;

create function private.clean_intro_nodes(p_nodes jsonb, p_context text, p_depth integer, p_budget integer)
returns table (nodes jsonb, used integer) language plpgsql immutable security invoker set search_path = '' as $$
declare
  node jsonb;
  kind text;
  child_context text;
  key_count integer;
  cleaned record;
  href text;
begin
  nodes := '[]'::jsonb;
  used := 0;
  if pg_catalog.jsonb_typeof(p_nodes) is distinct from 'array' then return; end if;
  if pg_catalog.jsonb_array_length(p_nodes) = 0 then
    if p_context in ('list', 'table', 'row', 'item', 'cell', 'link') then return; end if;
    return next;
    return;
  end if;
  if p_depth > 12 or pg_catalog.jsonb_array_length(p_nodes) > least(p_budget,
    case p_context when 'table' then 50 when 'row' then 12 else 200 end) then return; end if;
  for node in select value from pg_catalog.jsonb_array_elements(p_nodes) loop
    used := used + 1;
    if used > p_budget or pg_catalog.jsonb_typeof(node) is distinct from 'object' then return; end if;
    kind := node ->> 'type';
    if pg_catalog.jsonb_typeof(node -> 'type') is distinct from 'string' or not (case p_context
      when 'blocks' then kind in ('paragraph','h2','h3','h4','ul','ol','table','image','youtube')
      when 'inline' then kind in ('text','br','strong','link')
      when 'link' then kind in ('text','br','strong')
      when 'strong' then kind in ('text','br')
      when 'list' then kind = 'li'
      when 'item' then kind in ('paragraph','ul','ol')
      when 'table' then kind = 'tr'
      when 'row' then kind in ('td','th')
      when 'cell' then kind in ('paragraph','ul','ol')
      else false end) then return; end if;
    select count(*) into key_count from pg_catalog.jsonb_object_keys(node);
    case kind
      when 'text' then
        if key_count <> 2 or pg_catalog.jsonb_typeof(node -> 'text') is distinct from 'string'
            or node ->> 'text' = '' then return; end if;
        node := pg_catalog.jsonb_build_object('type', kind, 'text', node ->> 'text');
      when 'br' then
        if key_count <> 1 then return; end if;
        node := pg_catalog.jsonb_build_object('type', kind);
      when 'image' then
        if key_count <> 3 or pg_catalog.jsonb_typeof(node -> 'assetId') is distinct from 'string'
          or (node ->> 'assetId') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
          or pg_catalog.jsonb_typeof(node -> 'alt') is distinct from 'string' then return; end if;
        node := pg_catalog.jsonb_build_object('type', kind, 'assetId', (node ->> 'assetId')::uuid, 'alt', node ->> 'alt');
      when 'youtube' then
        if key_count <> 2 or pg_catalog.jsonb_typeof(node -> 'videoId') is distinct from 'string'
          or (node ->> 'videoId') !~ '^[a-zA-Z0-9_-]{11}$' then return; end if;
        node := pg_catalog.jsonb_build_object('type', kind, 'videoId', node ->> 'videoId');
      else
        if key_count <> (case when kind = 'link' then 3 else 2 end) then return; end if;
        child_context := case kind when 'ul' then 'list' when 'ol' then 'list' when 'li' then 'item'
          when 'table' then 'table' when 'tr' then 'row' when 'th' then 'cell' when 'td' then 'cell'
          when 'strong' then 'strong' when 'link' then 'link' else 'inline' end;
        select * into cleaned from private.clean_intro_nodes(node -> 'children', child_context, p_depth + 1, p_budget - used);
        if not found then return; end if;
        used := used + cleaned.used;
        if kind = 'link' then
          if pg_catalog.jsonb_typeof(node -> 'href') is distinct from 'string' then return; end if;
          href := private.normalize_intro_https_url(node ->> 'href');
          if href is null then return; end if;
          node := pg_catalog.jsonb_build_object('type', kind, 'href', href, 'children', cleaned.nodes);
        else
          node := pg_catalog.jsonb_build_object('type', kind, 'children', cleaned.nodes);
        end if;
    end case;
    nodes := nodes || pg_catalog.jsonb_build_array(node);
  end loop;
  return next;
end;
$$;

create function private.clean_intro_content(p_content jsonb)
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare cleaned record;
begin
  if pg_catalog.jsonb_typeof(p_content) is distinct from 'object'
    or pg_catalog.octet_length(p_content::text) > 131072
    or (p_content -> 'version') is distinct from '1'::jsonb
    or (select count(*) from pg_catalog.jsonb_object_keys(p_content)) <> 2 then return null; end if;
  select * into cleaned from private.clean_intro_nodes(p_content -> 'blocks', 'blocks', 1, 200);
  if not found then return null; end if;
  return pg_catalog.jsonb_build_object('version', 1, 'blocks', cleaned.nodes);
end;
$$;

create function private.intro_asset_refs(p_content jsonb)
returns table (id uuid) language sql immutable security invoker set search_path = '' as $$
  select distinct (block ->> 'assetId')::uuid
  from pg_catalog.jsonb_array_elements(coalesce(p_content -> 'blocks', '[]'::jsonb)) as block
  where block ->> 'type' = 'image';
$$;

create function public.save_tournament_intro_content_v1(p_tournament_id uuid, p_expected_revision integer, p_content jsonb)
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
      select id from private.intro_asset_refs(current_intro.content)
      except select id from private.intro_asset_refs(clean)
    ) order by a.id for update
  loop
    perform private.queue_intro_asset(asset);
  end loop;
  return pg_catalog.jsonb_build_object('ok', true, 'revision', p_expected_revision + 1);
end;
$$;

create function public.discard_tournament_intro_asset_v1(p_tournament_id uuid, p_asset_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare asset public.tournament_intro_assets;
begin
  if not private.lock_owned_tournament(p_tournament_id) then return '{"code":"not_owner"}'; end if;
  select * into asset from public.tournament_intro_assets
    where tournament_id = p_tournament_id and id = p_asset_id for update;
  if not found then return '{"code":"unavailable"}'; end if;
  if exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content) as ref
    where intro.tournament_id = p_tournament_id and ref.id = p_asset_id) then return '{"code":"referenced"}'; end if;
  perform private.queue_intro_asset(asset);
  return pg_catalog.jsonb_build_object('count', private.intro_asset_count(p_tournament_id));
end;
$$;

create function public.get_tournament_intro_asset_media_v1(p_slug text, p_event uuid, p_owner uuid, p_asset uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('key', asset.object_key, 'mime', asset.mime)
  from public.tournament_intro_assets as asset
  join public.tournaments as event on event.id = asset.tournament_id
  where asset.id = p_asset and asset.state = 'ready' and (
    (p_owner is not null and p_slug is null and event.id = p_event and event.owner_id = p_owner)
    or (p_owner is null and p_event is null and event.public_slug = p_slug
      and exists (select 1 from private.tournament_intro_state_v1(event.id, pg_catalog.statement_timestamp()) where "public")
      and exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content) as ref
        where intro.tournament_id = event.id and ref.id = p_asset))
  );
$$;

create function public.claim_tournament_intro_asset_deletes_v1()
returns table (asset_id uuid, tournament_id uuid, object_key text, batch_id uuid, digest text, write_state text, claim_id uuid)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare candidate record;
declare asset public.tournament_intro_assets;
declare claimed integer := 0;
begin
  -- Serialize with reservation, content edits and tournament deletion. The
  -- nonblocking lock keeps global workers from holding cross-event wait cycles.
  for candidate in select a.id, a.tournament_id from public.tournament_intro_assets as a
    where a.state in ('pending', 'ready') and a.expires_at <= pg_catalog.clock_timestamp()
      and not exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content) as ref
        where intro.tournament_id = a.tournament_id and ref.id = a.id)
    order by a.expires_at, a.id limit 20
  loop
    if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(candidate.tournament_id::text, 684033561924879125::bigint)) then continue; end if;
    select a.* into asset from public.tournament_intro_assets as a where a.id = candidate.id
      and a.state in ('pending', 'ready') and a.expires_at <= pg_catalog.clock_timestamp()
      and not exists (select 1 from public.tournament_intros as intro, lateral private.intro_asset_refs(intro.content) as ref
        where intro.tournament_id = a.tournament_id and ref.id = a.id) for update;
    if found then perform private.queue_intro_asset(asset); end if;
  end loop;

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

create function public.confirm_tournament_intro_asset_delete_v1(
  p_event uuid, p_asset uuid, p_claim uuid, p_batch uuid, p_gone boolean
)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare job public.tournament_intro_asset_deletes;
begin
  if p_claim is null or p_gone is null then return false; end if;
  perform private.lock_intro_asset_tournament(p_event);
  perform 1 from public.tournament_intro_assets where id = p_asset and tournament_id = p_event for update;
  select * into job from public.tournament_intro_asset_deletes where asset_id = p_asset and tournament_id = p_event for update;
  if not found or (job.claim_id, job.batch_id) is distinct from (p_claim, p_batch)
    or job.claim_until <= pg_catalog.clock_timestamp() then return false; end if;
  if p_gone then
    if job.write_state = 'in_flight' then return false; end if;
    update public.tournament_intro_assets set state = 'deleted' where id = p_asset and state = 'deleting';
    delete from public.tournament_intro_asset_deletes where asset_id = p_asset;
  else
    update public.tournament_intro_asset_deletes set claim_id = null, claim_until = null,
      next_attempt = pg_catalog.clock_timestamp() + interval '1 minute' * least(360, (1 << least(job.attempts, 9)))
      where asset_id = p_asset;
  end if;
  return true;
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

alter function private.lock_intro_asset_tournament(uuid) owner to postgres;
revoke all on function private.lock_intro_asset_tournament(uuid) from public, anon, authenticated, service_role;
alter function private.lock_intro_asset_owner(uuid, uuid) owner to postgres;
revoke all on function private.lock_intro_asset_owner(uuid, uuid) from public, anon, authenticated, service_role;
alter function private.intro_asset_count(uuid) owner to postgres;
revoke all on function private.intro_asset_count(uuid) from public, anon, authenticated, service_role;
alter function public.count_tournament_intro_assets_v1(uuid) owner to postgres;
revoke all on function public.count_tournament_intro_assets_v1(uuid) from public, anon, authenticated, service_role;
alter function private.queue_intro_asset(public.tournament_intro_assets) owner to postgres;
revoke all on function private.queue_intro_asset(public.tournament_intro_assets) from public, anon, authenticated, service_role;
alter function private.queue_deleted_tournament_intro_assets() owner to postgres;
revoke all on function private.queue_deleted_tournament_intro_assets() from public, anon, authenticated, service_role;
alter function public.reserve_tournament_intro_asset_v1(uuid, uuid, uuid, uuid) owner to postgres;
revoke all on function public.reserve_tournament_intro_asset_v1(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
alter function public.claim_tournament_intro_asset_v1(uuid, uuid, uuid, uuid, text, text, integer, integer, integer) owner to postgres;
revoke all on function public.claim_tournament_intro_asset_v1(uuid, uuid, uuid, uuid, text, text, integer, integer, integer) from public, anon, authenticated, service_role;
alter function public.report_tournament_intro_asset_write_v1(uuid, uuid, uuid, text, text) owner to postgres;
revoke all on function public.report_tournament_intro_asset_write_v1(uuid, uuid, uuid, text, text) from public, anon, authenticated, service_role;
alter function public.finalize_tournament_intro_asset_v1(uuid, uuid, uuid, uuid, text) owner to postgres;
revoke all on function public.finalize_tournament_intro_asset_v1(uuid, uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
alter function private.normalize_intro_https_url(text) owner to postgres;
revoke all on function private.normalize_intro_https_url(text) from public, anon, authenticated, service_role;
alter function private.clean_intro_nodes(jsonb, text, integer, integer) owner to postgres;
revoke all on function private.clean_intro_nodes(jsonb, text, integer, integer) from public, anon, authenticated, service_role;
alter function private.clean_intro_content(jsonb) owner to postgres;
revoke all on function private.clean_intro_content(jsonb) from public, anon, authenticated, service_role;
alter function private.intro_asset_refs(jsonb) owner to postgres;
revoke all on function private.intro_asset_refs(jsonb) from public, anon, authenticated, service_role;
alter function public.save_tournament_intro_content_v1(uuid, integer, jsonb) owner to postgres;
revoke all on function public.save_tournament_intro_content_v1(uuid, integer, jsonb) from public, anon, authenticated, service_role;
alter function public.discard_tournament_intro_asset_v1(uuid, uuid) owner to postgres;
revoke all on function public.discard_tournament_intro_asset_v1(uuid, uuid) from public, anon, authenticated, service_role;
alter function public.get_tournament_intro_asset_media_v1(text, uuid, uuid, uuid) owner to postgres;
revoke all on function public.get_tournament_intro_asset_media_v1(text, uuid, uuid, uuid) from public, anon, authenticated, service_role;
alter function public.claim_tournament_intro_asset_deletes_v1() owner to postgres;
revoke all on function public.claim_tournament_intro_asset_deletes_v1() from public, anon, authenticated, service_role;
alter function public.confirm_tournament_intro_asset_delete_v1(uuid, uuid, uuid, uuid, boolean) owner to postgres;
revoke all on function public.confirm_tournament_intro_asset_delete_v1(uuid, uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

grant execute on function public.count_tournament_intro_assets_v1(uuid) to authenticated;
grant execute on function public.reserve_tournament_intro_asset_v1(uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.claim_tournament_intro_asset_v1(uuid, uuid, uuid, uuid, text, text, integer, integer, integer) to service_role;
grant execute on function public.report_tournament_intro_asset_write_v1(uuid, uuid, uuid, text, text) to service_role;
grant execute on function public.finalize_tournament_intro_asset_v1(uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.save_tournament_intro_content_v1(uuid, integer, jsonb) to authenticated;
grant execute on function public.discard_tournament_intro_asset_v1(uuid, uuid) to authenticated;
grant execute on function public.get_tournament_intro_asset_media_v1(text, uuid, uuid, uuid) to service_role;
grant execute on function public.claim_tournament_intro_asset_deletes_v1() to service_role;
grant execute on function public.confirm_tournament_intro_asset_delete_v1(uuid, uuid, uuid, uuid, boolean) to service_role;
