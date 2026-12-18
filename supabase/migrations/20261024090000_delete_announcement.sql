-- M19 (#178 P2, web v1.20.0): the organiser can delete one announcement.
-- Plan: docs/delete-announcement-p2-plan.md (v3.1, D1=A keep 90 days, D2=A
-- confirmation dialog). Rollback: docs/rollback/delete-announcement-down-m19.sql
-- (roll the website back first).
--
-- Soft delete: the daily limit in post_announcement_v1 counts rows, so a hard
-- delete would let "post -> delete -> post" bypass it. post_announcement_v1 is
-- deliberately NOT changed: deleted rows keep counting.
--
-- Every reader of announcements gets `a.deleted_at is null`:
--   * public_announcements_v1 (website, App API, offline snapshots);
--   * push_message_v1 and push_recipients_v1 (a push already claimed stops
--     when the dispatcher asks for its content or recipients);
--   * cleanup_push_v1 removes rows deleted more than 90 days ago.
-- cancel_tournament keeps hard-deleting every announcement of the tournament,
-- deleted or not. Return types, attributes and ACLs of the four replaced
-- functions are unchanged and restated below.
set lock_timeout = '5s';

alter table public.announcements
  add column deleted_at timestamptz null,
  add column deleted_by uuid null;

-- Owner check before the lock (same order as post_announcement_v1), so a
-- stranger's UUID cannot make the caller wait on another tenant's lock. The
-- announcement is looked up inside the lock and must belong to the given
-- tournament: an owner cannot reach another tournament's announcement (IDOR).
-- Every refusal is the same not_found; "already deleted" is only reported to
-- the owner, after both checks. No global push lock (684033561924879126) is
-- taken, so this cannot form a cycle with register_push_v1. The tournament
-- does not have to be public or published any more.
create function public.delete_announcement_v1(p_tournament_id uuid, p_announcement_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  target_deleted_at timestamptz;
begin
  if uid is null or p_tournament_id is null or p_announcement_id is null
    or not exists (select 1 from public.tournaments as t
      where t.id = p_tournament_id and t.owner_id = uid) then
    return '{"ok":false,"code":"not_found"}'::jsonb;
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return '{"ok":false,"code":"not_found"}'::jsonb;
  end if;
  select a.deleted_at into target_deleted_at from public.announcements as a
  where a.id = p_announcement_id and a.tournament_id = p_tournament_id
  for update;
  if not found then return '{"ok":false,"code":"not_found"}'::jsonb; end if;
  if target_deleted_at is not null then return '{"ok":true}'::jsonb; end if;
  update public.announcements as a
  set deleted_at = pg_catalog.clock_timestamp(), deleted_by = uid
  where a.id = p_announcement_id and a.tournament_id = p_tournament_id;
  -- Unsent rows, claimed or not (same as cancel_tournament). A dispatcher
  -- that already claimed one finds no content/recipients and its
  -- complete_push_outbox_v1 call returns false, which it ignores.
  delete from public.push_outbox as o
  where o.announcement_id = p_announcement_id and o.sent_at is null;
  return '{"ok":true}'::jsonb;
end;
$$;
revoke all on function public.delete_announcement_v1(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.delete_announcement_v1(uuid,uuid) to authenticated;

create or replace function public.public_announcements_v1(p_tournament_id uuid)
returns table (id uuid, body text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id, a.body, a.created_at from public.announcements as a
  join public.tournaments as t on t.id = a.tournament_id
  where t.id = p_tournament_id and t.is_public and t.published_at is not null
    and a.deleted_at is null
  order by a.created_at desc, a.id desc limit 20;
$$;
revoke all on function public.public_announcements_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.public_announcements_v1(uuid) to anon, authenticated;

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
    and ((o.kind = 'announcement' and a.id is not null and a.deleted_at is null)
      or (o.kind = 'match_started' and m.status = 'playing' and m.team_a_id <> m.team_b_id
        and s.team_id in (m.team_a_id, m.team_b_id)))
  group by d.install_id, d.expo_token, o.kind
  order by d.install_id
  limit case when p_limit between 1 and 500 then p_limit else 500 end;
$$;
revoke all on function public.push_recipients_v1(uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.push_recipients_v1(uuid,uuid,integer) to service_role;

create or replace function public.push_message_v1(p_outbox_id uuid)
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
    and ((o.kind = 'announcement' and a.id is not null and a.deleted_at is null)
      or (o.kind = 'match_started' and m.status = 'playing' and m.team_a_id <> m.team_b_id
        and ta.id is not null and tb.id is not null));
$$;
revoke all on function public.push_message_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.push_message_v1(uuid) to service_role;

-- D1=A: deleted text is kept 90 days for abuse reports, then removed here.
create or replace function public.cleanup_push_v1()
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
  delete from public.announcements as a where a.deleted_at < stamp - interval '90 days';
end;
$$;
revoke all on function public.cleanup_push_v1() from public, anon, authenticated, service_role;
grant execute on function public.cleanup_push_v1() to postgres;

reset lock_timeout;
