-- M27 (prelaunch slice D-server, web v1.27.0): push registration v2 with
-- per-IP abuse limits and a transfer check.
-- Plan: tmp/plan-d-server.md. ADR: docs/adr/0022-push-registration-abuse-limits.md.
-- Rollback: docs/rollback/push-registration-v2-down-m27.sql.
--
-- Adds only new objects: private.push_ip_salt, private.push_ip_events and
-- public.register_push_v2. register_push_v1 (M21), push_recipients_v1,
-- cleanup_push_v1 and the push-dispatch Edge Function are NOT changed; the
-- old site keeps calling v1 until the new site is deployed.
--
-- * client_ip is never stored: v2 keeps only sha256(salt || client_ip) and
--   only for 1 hour. The salt lives in private.push_ip_salt (no role has any
--   privilege; only this SECURITY DEFINER function reads it) and is never
--   returned or logged. client_ip and its hash never appear in a result.
-- * The salt uses pg_catalog.gen_random_uuid() (strong random, built in;
--   pgcrypto is not used by any migration here), hashed twice into 64 bytes.
-- * v2 has no parameter defaults, so PostgREST never sees two candidates for
--   one call (PGRST203); the route always passes all 9 arguments.
-- * Every refusal returns jsonb; v2 never raises for client input:
--     {"ok":false,"code":"rejected"}                   -> route 400
--     {"ok":false,"code":"quota","retry_after_seconds":N} -> route 429
--     {"ok":false,"code":"transfer_secret_required"}   -> route 403 (v2 only)
--
-- No BEGIN/COMMIT (scripts/pgtap-scan.mjs rejects top-level transaction
-- control); `supabase db push` applies the file in one transaction.
set lock_timeout = '5s';

-- 1. Private tables ---------------------------------------------------------------
create table private.push_ip_salt (
  id boolean primary key default true check (id),
  salt bytea not null
);
insert into private.push_ip_salt (id, salt)
values (true,
  pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.gen_random_uuid()::text
    || pg_catalog.clock_timestamp()::text || pg_catalog.random()::text, 'UTF8'))
  || pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.gen_random_uuid()::text
    || pg_catalog.clock_timestamp()::text || pg_catalog.random()::text, 'UTF8')));

create table private.push_ip_events (
  created_at timestamptz not null,
  ip_hash bytea not null,
  kind text not null check (kind in ('device', 'transfer', 'rows')),
  tournament_id uuid,
  n integer not null default 1 check (n > 0)
);
create index push_ip_events_hash_kind_idx on private.push_ip_events (ip_hash, kind, created_at);
create index push_ip_events_created_idx on private.push_ip_events (created_at);

alter table private.push_ip_salt enable row level security;
alter table private.push_ip_events enable row level security;
revoke all on private.push_ip_salt, private.push_ip_events from public, anon, authenticated, service_role;

-- 2. Registration v2 (M21 register_push_v1 text; changes marked M27) --------------
-- subscriptions is a flat array of {tournament_id, team_id[, announcements]};
-- a null/missing team_id means announcements only. Invalid items are ignored,
-- deduplicated before limits, and never leak existence through response
-- details. A missing announcements means true.
create function public.register_push_v2(
  gateway_secret text, install_id uuid, install_secret text, expo_token text, subscriptions jsonb,
  contract_version integer, client_ip text, previous_install_id uuid, previous_install_secret text
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  rejected constant jsonb := '{"ok":false,"code":"rejected"}'::jsonb;
  device public.push_devices%rowtype;
  victim uuid;
  victim_secret bytea;
  victim_seen timestamptz;
  item jsonb;
  tid uuid;
  team uuid;
  valid jsonb := '[]'::jsonb;
  fresh jsonb := '[]'::jsonb;
  secret_digest bytea;
  ip_salt bytea;
  ip_digest bytea;
  stamp timestamptz;
  hits bigint;
  oldest timestamptz;
  retry_after integer := 0;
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
  -- M27: new arguments.
  if (contract_version is not null and contract_version not in (1, 2))
    or (client_ip is not null and pg_catalog.char_length(client_ip) > 64)
    or (previous_install_secret is not null
      and previous_install_secret !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$')
  then return rejected; end if;

  perform pg_catalog.pg_advisory_xact_lock(684033561924879126::bigint);
  -- M27: one stamp for every window and write, taken under the global lock so
  -- every earlier registration's events are at or before it.
  stamp := pg_catalog.clock_timestamp();
  -- M27: salted IP hash. A null client_ip shares the 'unknown' bucket.
  select s.salt into ip_salt from private.push_ip_salt as s where s.id;
  ip_digest := pg_catalog.sha256(ip_salt || pg_catalog.convert_to(coalesce(client_ip, 'unknown'), 'UTF8'));
  secret_digest := pg_catalog.sha256(pg_catalog.convert_to(install_secret, 'UTF8'));
  select d.* into device from public.push_devices as d where d.install_id = register_push_v2.install_id;
  if found and device.secret_hash <> secret_digest then return rejected; end if;
  select d.install_id, d.secret_hash, d.last_seen_at into victim, victim_secret, victim_seen
  from public.push_devices as d
  where d.expo_token = register_push_v2.expo_token and d.install_id <> register_push_v2.install_id;

  -- M27: contract 2 may take the token over only with the previous install's
  -- secret, or when the previous install has not been seen for 72 hours.
  -- Contracts null/1 keep the M21 takeover (IP transfer cap below).
  if victim is not null and contract_version = 2
    and not coalesce(
      (previous_install_id = victim
        and victim_secret = pg_catalog.sha256(pg_catalog.convert_to(previous_install_secret, 'UTF8')))
      or victim_seen < stamp - interval '72 hours', false)
  then return '{"ok":false,"code":"transfer_secret_required"}'::jsonb; end if;

  for item in select e.value from pg_catalog.jsonb_array_elements(subscriptions) as e(value) loop
    if pg_catalog.jsonb_typeof(item) <> 'object' then continue; end if;
    -- M21: announcements is optional; when present it must be a JSON boolean.
    if item -> 'announcements' is not null
      and pg_catalog.jsonb_typeof(item -> 'announcements') <> 'boolean'
    then return rejected; end if;
    begin
      tid := (item ->> 'tournament_id')::uuid;
      team := (item ->> 'team_id')::uuid;
    exception when invalid_text_representation then continue;
    end;
    if exists (select 1 from public.tournaments as t where t.id = tid and t.is_public and t.published_at is not null)
      and (team is null or exists (select 1 from public.teams as t where t.tournament_id = tid and t.id = team))
    then valid := valid || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('tournament_id', tid, 'team_id', team,
      'announcements', coalesce((item -> 'announcements')::boolean, true))); end if;
  end loop;
  -- M21: all rows of one tournament (compared as uuid, so case-insensitive)
  -- must carry the same announcements value. Checked before deduplication
  -- and the insert, so mixed values can never reach the unique constraint.
  if exists (select 1 from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid, announcements boolean)
    group by s.tournament_id having pg_catalog.count(distinct s.announcements) > 1)
  then return rejected; end if;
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

  -- M27: a new device must subscribe to something.
  if device.install_id is null and pg_catalog.jsonb_array_length(valid) = 0 then return rejected; end if;

  -- M27: per-tournament cap 20,000 (v1: 5,000) is a hard quota.
  if exists (
    select 1 from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid)
    group by s.tournament_id having pg_catalog.count(*) + (
      select pg_catalog.count(*) from public.push_subscriptions as existing
      where existing.tournament_id = s.tournament_id
        and existing.install_id <> register_push_v2.install_id
        and existing.install_id is distinct from victim
    ) > 20000
  ) then retry_after := 3600; end if;

  -- M27: hourly windows. A blocked window retries when its oldest event is an
  -- hour old; with several blocked windows the latest retry wins.
  if device.install_id is null then
    if (select pg_catalog.count(*) from public.push_devices as d where d.install_id is distinct from victim) >= 50000
    then retry_after := 3600; end if;
    select pg_catalog.count(*), pg_catalog.min(e.created_at) into hits, oldest
    from private.push_registration_events as e where e.created_at > stamp - interval '1 hour';
    if hits >= 3000 then
      retry_after := greatest(retry_after, least(3600, greatest(1,
        pg_catalog.ceil(extract(epoch from oldest + interval '1 hour' - stamp))::integer)));
    end if;
    select pg_catalog.count(*), pg_catalog.min(e.created_at) into hits, oldest
    from private.push_ip_events as e
    where e.ip_hash = ip_digest and e.kind = 'device' and e.created_at > stamp - interval '1 hour';
    if hits >= 150 then
      retry_after := greatest(retry_after, least(3600, greatest(1,
        pg_catalog.ceil(extract(epoch from oldest + interval '1 hour' - stamp))::integer)));
    end if;
  end if;
  if victim is not null then
    select pg_catalog.count(*), pg_catalog.min(e.created_at) into hits, oldest
    from private.push_ip_events as e
    where e.ip_hash = ip_digest and e.kind = 'transfer' and e.created_at > stamp - interval '1 hour';
    if hits >= 30 then
      retry_after := greatest(retry_after, least(3600, greatest(1,
        pg_catalog.ceil(extract(epoch from oldest + interval '1 hour' - stamp))::integer)));
    end if;
  end if;
  -- New (tournament_id, team_id) rows this install does not have yet, per tournament.
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tournament_id', x.tournament_id, 'n', x.n)), '[]'::jsonb)
  into fresh
  from (
    select s.tournament_id, pg_catalog.count(*)::integer as n
    from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid)
    where not exists (select 1 from public.push_subscriptions as existing
      where existing.install_id = register_push_v2.install_id
        and existing.tournament_id = s.tournament_id
        and existing.team_id is not distinct from s.team_id)
    group by s.tournament_id
  ) as x;
  select pg_catalog.max(least(3600, greatest(1,
    pg_catalog.ceil(extract(epoch from b.first_at + interval '1 hour' - stamp))::integer)))
  into hits
  from (
    select pg_catalog.min(e.created_at) as first_at
    from pg_catalog.jsonb_to_recordset(fresh) as f(tournament_id uuid, n integer)
    join private.push_ip_events as e
      on e.ip_hash = ip_digest and e.kind = 'rows' and e.tournament_id = f.tournament_id
        and e.created_at > stamp - interval '1 hour'
    group by f.tournament_id, f.n
    having pg_catalog.sum(e.n) + f.n > 1500
  ) as b;
  if hits is not null then retry_after := greatest(retry_after, hits::integer); end if;
  if retry_after > 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'quota', 'retry_after_seconds', retry_after);
  end if;

  delete from public.push_devices as d where d.install_id = victim;
  insert into public.push_devices as d (install_id, secret_hash, expo_token, created_at, last_seen_at)
  values (install_id, secret_digest, expo_token, stamp, stamp)
  on conflict on constraint push_devices_pkey do update set expo_token = excluded.expo_token, last_seen_at = excluded.last_seen_at;
  if device.install_id is null then
    insert into private.push_registration_events (created_at) values (stamp);
    insert into private.push_ip_events (created_at, ip_hash, kind) values (stamp, ip_digest, 'device');
  end if;
  if victim is not null then
    insert into private.push_ip_events (created_at, ip_hash, kind) values (stamp, ip_digest, 'transfer');
  end if;
  insert into private.push_ip_events (created_at, ip_hash, kind, tournament_id, n)
  select stamp, ip_digest, 'rows', f.tournament_id, f.n
  from pg_catalog.jsonb_to_recordset(fresh) as f(tournament_id uuid, n integer)
  where f.n > 0;
  delete from private.push_registration_events as e where e.created_at <= stamp - interval '1 hour';
  delete from private.push_ip_events as e where e.created_at <= stamp - interval '1 hour';
  delete from public.push_subscriptions as s where s.install_id = register_push_v2.install_id;
  insert into public.push_subscriptions (install_id, tournament_id, team_id, announcements)
  select register_push_v2.install_id, s.tournament_id, s.team_id, s.announcements
  from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid, announcements boolean);
  return '{"ok":true}'::jsonb;
end;
$$;
revoke all on function public.register_push_v2(text,uuid,text,text,jsonb,integer,text,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.register_push_v2(text,uuid,text,text,jsonb,integer,text,uuid,text) to anon;

notify pgrst, 'reload schema';

reset lock_timeout;
