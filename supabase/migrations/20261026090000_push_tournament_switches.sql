-- M21 (push B P4, web v1.22.0): per-tournament notification switches.
-- Plan: docs/push-p4-tournament-switches-plan.md (v3, approved 2026-10-23).
-- Rollback: docs/rollback/push-tournament-switches-down-m21.sql (restore the
-- functions first, then drop the column; run it BEFORE going back past M20).
--
-- push_subscriptions gains announcements (default true: existing rows and
-- old Apps keep receiving tournament announcements). Each subscription item
-- may carry an optional JSON boolean "announcements"; the App and the gateway
-- only ever send false, so the 65,536-byte input cap is unchanged for old
-- Apps. A non-boolean value, or two values within one tournament, returns the
-- existing {"ok":false,"code":"rejected"} (never raises: the gateway maps any
-- RPC error to 503 and the App would retry). All other validation, limits,
-- locks and token-takeover handling are the M13 text verbatim.
--
-- push_recipients_v1 is the M20 text plus `and s.announcements` on the
-- announcement branch only; match_started / match_result are unchanged.
-- Any later create or replace of push_recipients_v1 must start from THIS
-- text (supabase/tests/push_tournament_switches_test.sql guards it).
--
-- Not changed: push_message_v1, push_outbox, triggers, cleanup_push_v1, the
-- push-dispatch Edge Function. Signatures unchanged; no new RPC; EXECUTE
-- grants restated exactly as before (register: anon; recipients:
-- service_role). No BEGIN/COMMIT (scripts/pgtap-scan.mjs rejects top-level
-- transaction control); `supabase db push` applies the file atomically.
set lock_timeout = '5s';

-- 1. Column -----------------------------------------------------------------------
alter table public.push_subscriptions add column announcements boolean not null default true;

-- 2. Registration (M13 text; announcements added) ---------------------------------
-- subscriptions is a flat array of {tournament_id, team_id[, announcements]};
-- a null/missing team_id means announcements only. Invalid items are ignored,
-- deduplicated before limits, and never leak existence through response
-- details. A missing announcements means true.
create or replace function public.register_push_v1(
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
  insert into public.push_subscriptions (install_id, tournament_id, team_id, announcements)
  select register_push_v1.install_id, s.tournament_id, s.team_id, s.announcements
  from pg_catalog.jsonb_to_recordset(valid) as s(tournament_id uuid, team_id uuid, announcements boolean);
  return '{"ok":true}'::jsonb;
end;
$$;
revoke all on function public.register_push_v1(text,uuid,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.register_push_v1(text,uuid,text,text,jsonb) to anon;

-- 3. Recipients (M20 text; announcement branch honours announcements) -------------
create or replace function public.push_recipients_v1(p_outbox_id uuid, p_after uuid default null, p_limit integer default 500)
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
    and ((o.kind = 'announcement' and a.id is not null and a.deleted_at is null and s.announcements)
      or (o.kind = 'match_started' and m.status = 'playing' and m.team_a_id <> m.team_b_id
        and s.team_id in (m.team_a_id, m.team_b_id))
      or (o.kind = 'match_result' and m.status = 'done' and m.team_a_id <> m.team_b_id
        and s.team_id in (m.team_a_id, m.team_b_id)))
  group by d.install_id, d.expo_token, o.kind
  order by d.install_id
  limit case when p_limit between 1 and 500 then p_limit else 500 end;
$$;
revoke all on function public.push_recipients_v1(uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.push_recipients_v1(uuid,uuid,integer) to service_role;

notify pgrst, 'reload schema';

reset lock_timeout;
