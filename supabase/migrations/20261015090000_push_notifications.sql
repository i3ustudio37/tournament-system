-- M13 / push A S1. Database only; no credentials are stored in this file.
-- The private timestamp ledger survives unregister/token takeover so the
-- rolling 500/hour cap cannot be reset by deleting devices. All registration
-- mutations serialize on one advisory key; valid tournament ids then take
-- the existing schedule lock in id order, serializing with cancellation.
set lock_timeout = '5s';

create extension if not exists pg_net with schema extensions;
-- Best-effort revokes: grants made by supabase_admin may survive.
-- Acceptance does not depend on these revokes taking effect.
revoke usage on schema net from public, anon, authenticated;
revoke execute on all functions in schema net from public, anon, authenticated;
create extension if not exists pg_cron;

create table public.push_devices (
  install_id uuid primary key,
  secret_hash bytea not null check (pg_catalog.octet_length(secret_hash) = 32),
  expo_token text not null unique,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  last_seen_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index push_devices_last_seen_idx on public.push_devices (last_seen_at);
create table private.push_registration_events (
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index push_registration_events_created_idx on private.push_registration_events (created_at);

create table public.push_subscriptions (
  install_id uuid not null references public.push_devices (install_id) on delete cascade,
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  team_id uuid,
  foreign key (tournament_id, team_id) references public.teams (tournament_id, id) on delete cascade,
  unique nulls not distinct (install_id, tournament_id, team_id)
);
create index push_subscriptions_tournament_team_idx on public.push_subscriptions (tournament_id, team_id);

create table public.announcements (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  body text not null check (pg_catalog.char_length(body) between 1 and 200),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  created_by uuid not null
);
create index announcements_tournament_created_idx on public.announcements (tournament_id, created_at desc, id);
create table public.push_outbox (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  kind text not null check (kind in ('match_started', 'announcement')),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  match_id uuid references public.matches (id) on delete cascade,
  announcement_id uuid references public.announcements (id) on delete cascade,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  claimed_at timestamptz,
  sent_at timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  check ((kind = 'match_started' and match_id is not null and announcement_id is null)
    or (kind = 'announcement' and announcement_id is not null and match_id is null))
);
create unique index push_outbox_match_started_idx on public.push_outbox (match_id) where kind = 'match_started';
create index push_outbox_match_idx on public.push_outbox (match_id);
create index push_outbox_tournament_idx on public.push_outbox (tournament_id);
create index push_outbox_announcement_idx on public.push_outbox (announcement_id);
create index push_outbox_created_idx on public.push_outbox (created_at);

alter table public.push_devices enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.announcements enable row level security;
alter table public.push_outbox enable row level security;
alter table private.push_registration_events enable row level security;
revoke all on public.push_devices, public.push_subscriptions, public.announcements,
  public.push_outbox, private.push_registration_events from public, anon, authenticated, service_role;

-- Fixed 32-byte digest comparison: no early return based on secret contents.
-- Missing/inaccessible Vault and empty/malformed gateway values fail closed.
create function private.push_gateway_valid_v1(p_secret text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  expected text;
  expected_hash bytea;
  supplied_hash bytea;
  difference integer := 0;
begin
  select s.decrypted_secret into expected from vault.decrypted_secrets as s
  where s.name = 'push_gateway_secret';
  if expected is null or expected = '' or p_secret is null
    or pg_catalog.octet_length(p_secret) > 1024 then return false; end if;
  expected_hash := pg_catalog.sha256(pg_catalog.convert_to(expected, 'UTF8'));
  supplied_hash := pg_catalog.sha256(pg_catalog.convert_to(p_secret, 'UTF8'));
  for i in 0..31 loop
    difference := difference | (pg_catalog.get_byte(expected_hash, i) # pg_catalog.get_byte(supplied_hash, i));
  end loop;
  return difference = 0;
exception when others then return false;
end;
$$;
revoke all on function private.push_gateway_valid_v1(text) from public, anon, authenticated, service_role;

-- subscriptions is a flat array of {tournament_id, team_id}; a null/missing
-- team_id means announcements only. Invalid items are ignored, deduplicated
-- before limits, and never leak existence through response details.
create function public.register_push_v1(
  gateway_secret text, install_id uuid, install_secret text, expo_token text, subscriptions jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  rejected constant jsonb := '{"ok":false,"code":"rejected"}'::jsonb;
  device public.push_devices%rowtype;
  victim uuid;
  item jsonb;
  tid uuid;
  team uuid;
  valid jsonb := '[]'::jsonb;
  secret_digest bytea;
  stamp timestamptz;
begin
  if not private.push_gateway_valid_v1(gateway_secret) then return rejected; end if;
  if install_id is null or install_secret is null
    or install_secret !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'
    or expo_token is null or pg_catalog.octet_length(expo_token) > 256
    or expo_token !~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$'
    or subscriptions is null or pg_catalog.jsonb_typeof(subscriptions) <> 'array'
    or pg_catalog.octet_length(subscriptions::text) > 65536
  then return rejected; end if;
  if pg_catalog.jsonb_array_length(subscriptions) > 630 then return rejected; end if;

  perform pg_catalog.pg_advisory_xact_lock(684033561924879126::bigint);
  secret_digest := pg_catalog.sha256(pg_catalog.convert_to(install_secret, 'UTF8'));
  select d.* into device from public.push_devices as d where d.install_id = register_push_v1.install_id;
  if found and device.secret_hash <> secret_digest then return rejected; end if;
  select d.install_id into victim from public.push_devices as d
  where d.expo_token = register_push_v1.expo_token and d.install_id <> register_push_v1.install_id;

  for item in select e.value from pg_catalog.jsonb_array_elements(subscriptions) as e(value) loop
    if pg_catalog.jsonb_typeof(item) <> 'object' then continue; end if;
    begin
      tid := (item ->> 'tournament_id')::uuid;
      team := (item ->> 'team_id')::uuid;
    exception when invalid_text_representation then continue;
    end;
    if exists (select 1 from public.tournaments as t where t.id = tid and t.is_public and t.published_at is not null)
      and (team is null or exists (select 1 from public.teams as t where t.tournament_id = tid and t.id = team))
    then valid := valid || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('tournament_id', tid, 'team_id', team)); end if;
  end loop;
  select coalesce(pg_catalog.jsonb_agg(distinct e.value), '[]'::jsonb) into valid
  from pg_catalog.jsonb_array_elements(valid) as e(value);
  if (select pg_catalog.count(distinct s.tournament_id) from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid)) > 30
    or exists (select 1 from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid)
      group by s.tournament_id having pg_catalog.count(s.team_id) > 20)
  then return rejected; end if;

  for tid in select distinct s.tournament_id from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid)
    order by s.tournament_id loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(tid::text, 684033561924879125::bigint));
  end loop;
  -- Recheck after acquiring publication/cancellation locks.
  select coalesce(pg_catalog.jsonb_agg(e.value), '[]'::jsonb) into valid
  from pg_catalog.jsonb_array_elements(valid) as e(value)
  join public.tournaments as t on t.id = (e.value ->> 'tournament_id')::uuid
  where t.is_public and t.published_at is not null
    and (e.value ->> 'team_id' is null or exists (select 1 from public.teams as team_row
      where team_row.tournament_id = t.id and team_row.id = (e.value ->> 'team_id')::uuid));
  if exists (
    select 1 from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid)
    group by s.tournament_id having pg_catalog.count(*) + (
      select pg_catalog.count(*) from public.push_subscriptions as existing
      where existing.tournament_id = s.tournament_id
        and existing.install_id <> register_push_v1.install_id
        and existing.install_id is distinct from victim
    ) > 5000
  ) then return rejected; end if;
  stamp := pg_catalog.clock_timestamp();
  if device.install_id is null then
    if (select pg_catalog.count(*) from private.push_registration_events as e where e.created_at > stamp - interval '1 hour') >= 500
      or (select pg_catalog.count(*) from public.push_devices as d where d.install_id is distinct from victim) >= 20000
    then return rejected; end if;
  end if;

  delete from public.push_devices as d where d.install_id = victim;
  insert into public.push_devices as d (install_id, secret_hash, expo_token, created_at, last_seen_at)
  values (install_id, secret_digest, expo_token, stamp, stamp)
  on conflict on constraint push_devices_pkey do update set expo_token = excluded.expo_token, last_seen_at = excluded.last_seen_at;
  if device.install_id is null then
    insert into private.push_registration_events (created_at) values (stamp);
  end if;
  delete from private.push_registration_events as e where e.created_at <= stamp - interval '1 hour';
  delete from public.push_subscriptions as s where s.install_id = register_push_v1.install_id;
  insert into public.push_subscriptions (install_id, tournament_id, team_id)
  select register_push_v1.install_id, s.tournament_id, s.team_id
  from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid);
  return '{"ok":true}'::jsonb;
end;
$$;
revoke all on function public.register_push_v1(text,uuid,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.register_push_v1(text,uuid,text,text,jsonb) to anon;

create function public.unregister_push_v1(gateway_secret text, install_id uuid, install_secret text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.push_gateway_valid_v1(gateway_secret) or install_id is null or install_secret is null
    or install_secret !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'
  then return '{"ok":false,"code":"rejected"}'::jsonb; end if;
  perform pg_catalog.pg_advisory_xact_lock(684033561924879126::bigint);
  delete from public.push_devices as d where d.install_id = unregister_push_v1.install_id
    and d.secret_hash = pg_catalog.sha256(pg_catalog.convert_to(install_secret, 'UTF8'));
  if not found then return '{"ok":false,"code":"rejected"}'::jsonb; end if;
  return '{"ok":true}'::jsonb;
end;
$$;
revoke all on function public.unregister_push_v1(text,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.unregister_push_v1(text,uuid,text) to anon;

create function public.post_announcement_v1(tournament_id uuid, body text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  trimmed text := pg_catalog.btrim(body, E' \t\n\r');
  new_id uuid;
  today date := (pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date;
begin
  if (select auth.uid()) is null or not exists (select 1 from public.tournaments as t
    where t.id = tournament_id and t.owner_id = (select auth.uid())) then
    return '{"ok":false,"code":"not_found"}'::jsonb;
  end if;
  if not private.lock_owned_tournament(tournament_id) then return '{"ok":false,"code":"not_found"}'::jsonb; end if;
  if not exists (select 1 from public.tournaments as t where t.id = tournament_id and t.is_public and t.published_at is not null)
  then return '{"ok":false,"code":"not_published"}'::jsonb; end if;
  -- Validate the original text too: trimming must not hide forbidden controls.
  if body is null or pg_catalog.char_length(trimmed) not between 1 and 200
    or pg_catalog.replace(body, E'\n', '') ~ '[[:cntrl:]]'
    or body ~ U&'[\007F-\009F\202A-\202E\2066-\2069]'
  then return '{"ok":false,"code":"invalid_body"}'::jsonb; end if;
  if (select pg_catalog.count(*) from public.announcements as a where a.tournament_id = post_announcement_v1.tournament_id
    and a.created_at >= (today::timestamp at time zone 'Asia/Taipei')
    and a.created_at < ((today + 1)::timestamp at time zone 'Asia/Taipei')) >= 10
  then return '{"ok":false,"code":"daily_limit"}'::jsonb; end if;
  insert into public.announcements (tournament_id, body, created_by)
    values (tournament_id, trimmed, (select auth.uid())) returning id into new_id;
  insert into public.push_outbox (kind, tournament_id, announcement_id) values ('announcement', tournament_id, new_id);
  return pg_catalog.jsonb_build_object('ok', true, 'id', new_id);
end;
$$;
revoke all on function public.post_announcement_v1(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.post_announcement_v1(uuid,text) to authenticated;

create function public.public_announcements_v1(p_tournament_id uuid)
returns table (id uuid, body text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id, a.body, a.created_at from public.announcements as a
  join public.tournaments as t on t.id = a.tournament_id
  where t.id = p_tournament_id and t.is_public and t.published_at is not null
  order by a.created_at desc, a.id desc limit 20;
$$;
revoke all on function public.public_announcements_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.public_announcements_v1(uuid) to anon, authenticated;

create function private.enqueue_match_push_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
begin
  if old.status = 'pending' and new.status = 'playing' and new.team_a_id is not null
    and new.team_b_id is not null and new.team_a_id <> new.team_b_id
    and exists (select 1 from public.tournaments as t where t.id = new.tournament_id and t.is_public and t.published_at is not null)
  then
    insert into public.push_outbox (kind, tournament_id, match_id)
    values ('match_started', new.tournament_id, new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.enqueue_match_push_v1() from public, anon, authenticated, service_role;
create trigger matches_enqueue_push after update of status on public.matches
for each row execute function private.enqueue_match_push_v1();

create function private.push_http_post_v1(url text, headers jsonb, body jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
begin
  return net.http_post(url := url, headers := headers, body := body);
end;
$$;
alter function private.push_http_post_v1(text,jsonb,jsonb) owner to postgres;
revoke all on function private.push_http_post_v1(text,jsonb,jsonb) from public, anon, authenticated, service_role;

create function private.dispatch_push_outbox_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
  dispatch_secret text;
  dispatch_url text;
begin
  select s.decrypted_secret into dispatch_secret from vault.decrypted_secrets as s where s.name = 'push_dispatch_secret';
  select s.decrypted_secret into dispatch_url from vault.decrypted_secrets as s where s.name = 'push_dispatch_url';
  if coalesce(dispatch_secret, '') = '' or coalesce(dispatch_url, '') = '' then return new; end if;
  perform private.push_http_post_v1(url := dispatch_url,
    headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'x-push-dispatch-secret', dispatch_secret),
    body := pg_catalog.jsonb_build_object('id', new.id));
  return new;
exception when others then
  -- Deliberately no log, SQLERRM or last_error: they can contain credentials.
  return new;
end;
$$;
revoke all on function private.dispatch_push_outbox_v1() from public, anon, authenticated, service_role;
create trigger push_outbox_dispatch after insert on public.push_outbox
for each row execute function private.dispatch_push_outbox_v1();

-- Service RPCs: claims never expire/retry in v1. One id per webhook, one
-- atomic UPDATE winner under concurrent calls. Recipients recheck public and
-- playing state; tokens leave the database only through this service RPC.
create function public.claim_push_outbox_v1(p_outbox_id uuid)
returns setof public.push_outbox language sql volatile security definer set search_path = '' as $$
  update public.push_outbox as o set claimed_at = pg_catalog.clock_timestamp(), attempts = o.attempts + 1
  where o.id = p_outbox_id and o.sent_at is null and o.claimed_at is null returning o.*;
$$;
revoke all on function public.claim_push_outbox_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_push_outbox_v1(uuid) to service_role;

-- One row per device, paged by install_id (PostgREST max_rows would silently
-- truncate a single call). team_ids: the followed teams of this match (sorted,
-- no null) for match_started; '{}' for announcements. p_limit outside 1..500
-- (or null) means 500.
create function public.push_recipients_v1(p_outbox_id uuid, p_after uuid default null, p_limit integer default 500)
returns table (install_id uuid, expo_token text, team_ids uuid[])
language sql stable security definer set search_path = '' as $$
  select d.install_id, d.expo_token,
    case when o.kind = 'announcement' then '{}'::uuid[]
      else pg_catalog.array_agg(distinct s.team_id order by s.team_id) filter (where s.team_id is not null) end
  from public.push_outbox as o
  join public.tournaments as t on t.id = o.tournament_id and t.is_public and t.published_at is not null
  join public.push_subscriptions as s on s.tournament_id = t.id
  join public.push_devices as d on d.install_id = s.install_id
  left join public.matches as m on m.id = o.match_id and m.tournament_id = t.id
  left join public.announcements as a on a.id = o.announcement_id and a.tournament_id = t.id
  where o.id = p_outbox_id and o.claimed_at is not null and o.sent_at is null
    and (p_after is null or d.install_id > p_after)
    and ((o.kind = 'announcement' and a.id is not null)
      or (o.kind = 'match_started' and m.status = 'playing' and m.team_a_id <> m.team_b_id
        and s.team_id in (m.team_a_id, m.team_b_id)))
  group by d.install_id, d.expo_token, o.kind
  order by d.install_id
  limit case when p_limit between 1 and 500 then p_limit else 500 end;
$$;
revoke all on function public.push_recipients_v1(uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.push_recipients_v1(uuid,uuid,integer) to service_role;

-- Public notification content for one claimed, unsent item. Same visibility
-- rules as recipients: zero rows once the match is undone, the tournament is
-- unpublished/private, or the announcement is gone.
create function public.push_message_v1(p_outbox_id uuid)
returns table (kind text, tournament_code text, tournament_name text, match_id uuid, round_no integer,
  court_no integer, team_a_id uuid, team_a_name text, team_b_id uuid, team_b_name text,
  announcement_id uuid, announcement_body text)
language sql stable security definer set search_path = '' as $$
  select o.kind, t.public_slug, t.name, m.id, m.round_no, m.court_no,
    ta.id, ta.name, tb.id, tb.name, a.id, a.body
  from public.push_outbox as o
  join public.tournaments as t on t.id = o.tournament_id and t.is_public and t.published_at is not null
  left join public.matches as m on m.id = o.match_id and m.tournament_id = t.id
  left join public.teams as ta on ta.id = m.team_a_id and ta.tournament_id = t.id
  left join public.teams as tb on tb.id = m.team_b_id and tb.tournament_id = t.id
  left join public.announcements as a on a.id = o.announcement_id and a.tournament_id = t.id
  where o.id = p_outbox_id and o.claimed_at is not null and o.sent_at is null
    and ((o.kind = 'announcement' and a.id is not null)
      or (o.kind = 'match_started' and m.status = 'playing' and m.team_a_id <> m.team_b_id
        and ta.id is not null and tb.id is not null));
$$;
revoke all on function public.push_message_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.push_message_v1(uuid) to service_role;

-- Closed error vocabulary: never persist arbitrary provider text or tokens.
create function public.complete_push_outbox_v1(p_outbox_id uuid, p_error text default null)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.push_outbox as o set sent_at = pg_catalog.clock_timestamp(),
    last_error = case when p_error is null then null
      when p_error in ('skipped', 'dispatch_failed', 'expo_failed') then p_error else 'dispatch_failed' end
  where o.id = p_outbox_id and o.claimed_at is not null and o.sent_at is null;
  return found;
end;
$$;
revoke all on function public.complete_push_outbox_v1(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.complete_push_outbox_v1(uuid,text) to service_role;

-- Match the token observed by the worker, so a late DeviceNotRegistered
-- response cannot delete a device whose token rotated in the meantime.
create function public.prune_push_device_v1(p_install_id uuid, p_expo_token text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(684033561924879126::bigint);
  delete from public.push_devices as d where d.install_id = p_install_id and d.expo_token = p_expo_token;
  return found;
end;
$$;
revoke all on function public.prune_push_device_v1(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.prune_push_device_v1(uuid,text) to service_role;

create function public.cleanup_push_v1()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  stamp timestamptz := pg_catalog.clock_timestamp();
  today date := (stamp at time zone 'Asia/Taipei')::date;
begin
  perform pg_catalog.pg_advisory_xact_lock(684033561924879126::bigint);
  delete from public.push_subscriptions as s using public.tournaments as t
  where s.tournament_id = t.id and (not t.is_public or t.published_at is null
    or today > coalesce((select pg_catalog.max(d.day_date) from public.event_days as d where d.tournament_id = t.id),
      (t.created_at at time zone 'Asia/Taipei')::date) + 30);
  delete from public.push_devices as d where d.last_seen_at < stamp - interval '90 days';
  delete from public.push_outbox as o where o.created_at < stamp - interval '30 days';
  delete from private.push_registration_events as e where e.created_at <= stamp - interval '1 hour';
end;
$$;
revoke all on function public.cleanup_push_v1() from public, anon, authenticated, service_role;
grant execute on function public.cleanup_push_v1() to postgres;
select cron.schedule('push-cleanup-daily', '0 19 * * *', 'select public.cleanup_push_v1();');

-- cancel_tournament below is M7 verbatim plus three transactional deletions.
create or replace function public.cancel_tournament(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_confirm_name text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  marker text;
  current_revision bigint;
  next_revision bigint;
  current_name text;
  current_is_public boolean;
  current_published_at timestamptz;
  matches_snapshot jsonb;
  entries_snapshot jsonb;
  cleared_match_count integer;
  scored_match_count integer;
begin
  -- Keep the same owner-before-lock ordering as publish_tournament.
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  marker := pg_catalog.current_setting(
    'private.schedule_revision_markers', true
  );
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if current_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  select tournament.name, tournament.is_public, tournament.published_at
  into current_name, current_is_public, current_published_at
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if not current_is_public or current_published_at is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_published'
    );
  end if;

  if p_confirm_name is distinct from current_name then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'confirm_mismatch'
    );
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id),
    '[]'::jsonb
  )
  into matches_snapshot
  from public.matches as match_row
  where match_row.tournament_id = p_tournament_id;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry_row)
      order by entry_row.stage_id, entry_row.team_id),
    '[]'::jsonb
  )
  into entries_snapshot
  from public.stage_entries as entry_row
  where entry_row.tournament_id = p_tournament_id;

  cleared_match_count := pg_catalog.jsonb_array_length(matches_snapshot);

  select pg_catalog.count(*)::integer
  into scored_match_count
  from public.matches as match_row
  where match_row.tournament_id = p_tournament_id
    and (match_row.score_a is not null
      or match_row.score_b is not null
      or match_row.end_scores is not null);

  insert into public.tournament_cancellations (
    tournament_id,
    actor,
    cleared_match_count,
    scored_match_count,
    matches_snapshot,
    entries_snapshot
  ) values (
    p_tournament_id,
    (select auth.uid()),
    cleared_match_count,
    scored_match_count,
    matches_snapshot,
    entries_snapshot
  );

  -- M13: cancellation clears all public push state before re-publication.
  delete from public.push_subscriptions as subscription where subscription.tournament_id = p_tournament_id;
  delete from public.push_outbox as outbox where outbox.tournament_id = p_tournament_id;
  delete from public.announcements as announcement where announcement.tournament_id = p_tournament_id;

  delete from public.matches as match_row
  where match_row.tournament_id = p_tournament_id;

  delete from public.stage_entries as entry_row
  where entry_row.tournament_id = p_tournament_id;

  -- M7 (#19): a re-published tournament must not inherit old play-offs.
  delete from public.stage_tie_resolutions as resolution
  where resolution.tournament_id = p_tournament_id;

  update public.tournaments as tournament
  set published_at = null,
      is_public = false
  where tournament.id = p_tournament_id;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'clearedMatchCount', cleared_match_count,
    'scoredMatchCount', scored_match_count
  );
end;
$$;

revoke execute on function public.cancel_tournament(uuid,bigint,text) from public, anon, service_role;
grant execute on function public.cancel_tournament(uuid,bigint,text) to authenticated;


reset lock_timeout;
