-- M26 (prelaunch slice H-web, web v1.26.0): push reliability.
-- Plan: tmp/hweb-plan.md (H2, H3, H4, H6, H8, H9 plus the security / plan
-- review dispositions). Rollback: docs/rollback/push-reliability-down.sql.
--
-- H3  claim_push_outbox_v1 takes a 5-minute lease (retry_at) and a fresh
--     claim_token; a row whose lease is due can be claimed again.
-- H4  token-checked service RPCs: complete_push_outbox_v2, defer_push_outbox_v1,
--     checkpoint_push_outbox_v1. complete_push_outbox_v1 is unchanged for the
--     old Edge Function.
-- H3/H4/H6  dispatch_due_push_v1 finishes stale rows and re-posts unclaimed
--     immediate rows, delayed rows and claimed rows whose lease is due.
--     A match_changed row is expired only when its match left 'pending'.
-- H8  a match_result row is added again after reopen -> done or a done -> done
--     score change, at most 3 per match and 30 corrections per tournament per
--     Asia/Taipei day. An unclaimed, unsent row is reused.
-- H9  post_announcement_v1 gains client_key (idempotent replay).
--
-- Only columns, indexes, functions and one trigger change; no data rewrite.
-- Every new or replaced function: SECURITY DEFINER, search_path '', revoke
-- from public, anon, authenticated, service_role, then the grant it had.
-- No BEGIN/COMMIT (scripts/pgtap-scan.mjs rejects top-level transaction
-- control); `supabase db push` applies the file in one transaction.
set lock_timeout = '5s';

lock table public.matches, public.teams, public.push_outbox, public.announcements in share row exclusive mode;

-- 1. Columns and indexes ---------------------------------------------------------
alter table public.push_outbox
  add column retry_at timestamptz null,
  add column claim_token uuid null,
  add column send_cursor uuid null;
alter table public.announcements
  add column client_key uuid null;
create unique index announcements_client_key_idx on public.announcements (tournament_id, client_key)
  where client_key is not null;

-- H8: only one unclaimed, unsent result row per match; a new one may follow
-- after the previous row is claimed or sent.
drop index public.push_outbox_match_result_idx;
create unique index push_outbox_match_result_open_idx on public.push_outbox (match_id)
  where kind = 'match_result' and claimed_at is null and sent_at is null;

-- 2. Claim with a lease (H3) --------------------------------------------------------
-- Same signature and return type. retry_at = lease end (longer than the Edge
-- Function's 120 s deadline); claim_token identifies this claim.
create or replace function public.claim_push_outbox_v1(p_outbox_id uuid)
returns setof public.push_outbox language sql volatile security definer set search_path = '' as $$
  update public.push_outbox as o set claimed_at = pg_catalog.clock_timestamp(),
    retry_at = pg_catalog.clock_timestamp() + interval '5 minutes',
    claim_token = pg_catalog.gen_random_uuid(),
    attempts = o.attempts + 1
  where o.id = p_outbox_id and o.sent_at is null
    and (o.claimed_at is null or o.retry_at <= pg_catalog.clock_timestamp())
    and (o.not_before is null or o.not_before <= pg_catalog.clock_timestamp()) returning o.*;
$$;
revoke all on function public.claim_push_outbox_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_push_outbox_v1(uuid) to service_role;

-- 3. Token-checked service RPCs (H3/H4, F1, F8, C1) ----------------------------------
-- A stale worker whose lease was claimed again holds an old token and changes
-- nothing. A null token never matches.
create function public.complete_push_outbox_v2(p_outbox_id uuid, p_claim_token uuid, p_error text default null)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.push_outbox as o set sent_at = pg_catalog.clock_timestamp(),
    last_error = case when p_error is null then null
      when p_error in ('skipped', 'dispatch_failed', 'expo_failed') then p_error else 'dispatch_failed' end,
    claim_token = null
  where o.id = p_outbox_id and o.claim_token = p_claim_token and o.sent_at is null;
  return found;
end;
$$;
revoke all on function public.complete_push_outbox_v2(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.complete_push_outbox_v2(uuid,uuid,text) to service_role;

-- The deferring worker gives up its claim: the row stays claimed and unsent,
-- the cursor is saved and the minutely job re-posts it once retry_at is due.
create function public.defer_push_outbox_v1(p_outbox_id uuid, p_claim_token uuid, p_cursor uuid, p_retry_seconds integer)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.push_outbox as o set send_cursor = p_cursor,
    retry_at = pg_catalog.clock_timestamp()
      + least(greatest(coalesce(p_retry_seconds, 15), 15), 600) * interval '1 second',
    claim_token = null
  where o.id = p_outbox_id and o.claim_token = p_claim_token and o.sent_at is null;
  return found;
end;
$$;
revoke all on function public.defer_push_outbox_v1(uuid,uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.defer_push_outbox_v1(uuid,uuid,uuid,integer) to service_role;

-- After every fully handled batch: save the cursor and extend the lease.
create function public.checkpoint_push_outbox_v1(p_outbox_id uuid, p_claim_token uuid, p_cursor uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.push_outbox as o set send_cursor = p_cursor,
    retry_at = pg_catalog.clock_timestamp() + interval '5 minutes'
  where o.id = p_outbox_id and o.claim_token = p_claim_token and o.sent_at is null;
  return found;
end;
$$;
revoke all on function public.checkpoint_push_outbox_v1(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.checkpoint_push_outbox_v1(uuid,uuid,uuid) to service_role;

-- 4. Minutely job (H3, H4, H6, F2) ---------------------------------------------------
-- a. Finish:
--    - unclaimed rows of every kind 15 minutes after their due time
--      (not_before, else created_at): 'undelivered' after three POSTs, else
--      'expired';
--    - unclaimed match_changed rows whose match is no longer 'pending' (H6;
--      the M22 "match time has passed" rule is gone);
--    - claimed, unsent rows: lease due after five claims -> 'expo_failed';
--      created more than 60 minutes ago -> 'undelivered' (F2).
-- b/c. POST again (each POST counts in dispatch_posts):
--    1. delayed kinds due now, dispatch_posts < 3 (as M23);
--    2. immediate kinds (no not_before) older than 1 minute, dispatch_posts < 6
--       (a lost insert-trigger POST);
--    3. claimed rows whose lease is due, attempts < 5, dispatch_posts < 6.
-- The cron job push-due-minutely is not changed.
create or replace function private.dispatch_due_push_v1()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  stamp timestamptz := pg_catalog.now();
  dispatch_secret text;
  dispatch_url text;
  due record;
  pass integer;
begin
  update public.push_outbox as o
  set sent_at = stamp,
      last_error = case when o.dispatch_posts >= 3 and coalesce(o.not_before, o.created_at) < stamp - interval '15 minutes'
        then 'undelivered' else 'expired' end
  where o.claimed_at is null and o.sent_at is null
    and (coalesce(o.not_before, o.created_at) < stamp - interval '15 minutes'
      or (o.kind = 'match_changed' and exists (select 1 from public.matches as m
        where m.id = o.match_id and m.status <> 'pending')));

  update public.push_outbox as o
  set sent_at = stamp,
      last_error = case when o.created_at < stamp - interval '60 minutes' then 'undelivered' else 'expo_failed' end,
      claim_token = null
  where o.claimed_at is not null and o.sent_at is null
    and ((o.retry_at <= stamp and o.attempts >= 5) or o.created_at < stamp - interval '60 minutes');

  select s.decrypted_secret into dispatch_secret from vault.decrypted_secrets as s where s.name = 'push_dispatch_secret';
  select s.decrypted_secret into dispatch_url from vault.decrypted_secrets as s where s.name = 'push_dispatch_url';
  if coalesce(dispatch_secret, '') = '' or coalesce(dispatch_url, '') = '' then return; end if;

  for pass in 1..3 loop
    for due in
      select o.id from public.push_outbox as o
      where o.sent_at is null
        and ((pass = 1 and o.kind in ('match_changed', 'match_advanced') and o.claimed_at is null
            and o.not_before <= stamp and o.dispatch_posts < 3)
          or (pass = 2 and o.kind not in ('match_changed', 'match_advanced') and o.claimed_at is null
            and o.not_before is null and o.created_at <= stamp - interval '1 minute' and o.dispatch_posts < 6)
          or (pass = 3 and o.claimed_at is not null and o.retry_at <= stamp
            and o.attempts < 5 and o.dispatch_posts < 6))
      order by coalesce(o.not_before, o.created_at), o.id
      limit 200
      for update skip locked
    loop
      begin
        update public.push_outbox as o set dispatch_posts = o.dispatch_posts + 1 where o.id = due.id;
        begin
          perform private.push_http_post_v1(url := dispatch_url,
            headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'x-push-dispatch-secret', dispatch_secret),
            body := pg_catalog.jsonb_build_object('id', due.id));
        exception when others then
          null;
        end;
      exception when others then
        null;
      end;
    end loop;
  end loop;
exception when others then
  -- Deliberately no log, SQLERRM or last_error: they can contain credentials.
  return;
end;
$$;
revoke all on function private.dispatch_due_push_v1() from public, anon, authenticated, service_role;

-- 5. Match result after reopen or score correction (H8, F4) ---------------------------
-- The match_started branch is the M13 text unchanged. The result branch also
-- fires on done -> done when score_a or score_b changes. Caps (Asia/Taipei
-- day): 3 result rows per match; 30 correction rows (a result row that has
-- an earlier result row for the same match) per tournament, checked only when
-- the new row would itself be a correction. Fail-soft as M20.
create or replace function private.enqueue_match_push_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
  today date;
begin
  if old.status = 'pending' and new.status = 'playing' and new.team_a_id is not null
    and new.team_b_id is not null and new.team_a_id <> new.team_b_id
    and exists (select 1 from public.tournaments as t where t.id = new.tournament_id and t.is_public and t.published_at is not null)
  then
    insert into public.push_outbox (kind, tournament_id, match_id)
    values ('match_started', new.tournament_id, new.id) on conflict do nothing;
  end if;
  if ((old.status in ('pending', 'playing') and new.status = 'done')
      or (old.status = 'done' and new.status = 'done'
        and (old.score_a is distinct from new.score_a or old.score_b is distinct from new.score_b)))
    and new.team_a_id is not null
    and new.team_b_id is not null and new.team_a_id <> new.team_b_id
    and exists (select 1 from public.tournaments as t where t.id = new.tournament_id and t.is_public and t.published_at is not null)
  then
    begin
      today := (pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date;
      if (select pg_catalog.count(*) from public.push_outbox as o
          where o.match_id = new.id and o.kind = 'match_result'
            and o.created_at >= (today::timestamp at time zone 'Asia/Taipei')
            and o.created_at < ((today + 1)::timestamp at time zone 'Asia/Taipei')) < 3
        and (not exists (select 1 from public.push_outbox as p where p.match_id = new.id and p.kind = 'match_result')
          or (select pg_catalog.count(*) from public.push_outbox as o
              where o.tournament_id = new.tournament_id and o.kind = 'match_result'
                and o.created_at >= (today::timestamp at time zone 'Asia/Taipei')
                and o.created_at < ((today + 1)::timestamp at time zone 'Asia/Taipei')
                and exists (select 1 from public.push_outbox as p
                  where p.match_id = o.match_id and p.kind = 'match_result'
                    and (p.created_at, p.id) < (o.created_at, o.id))) < 30)
      then
        insert into public.push_outbox (kind, tournament_id, match_id)
        values ('match_result', new.tournament_id, new.id)
        on conflict (match_id) where kind = 'match_result' and claimed_at is null and sent_at is null do nothing;
      end if;
    exception when others then
      null;
    end;
  end if;
  return new;
end;
$$;
revoke all on function private.enqueue_match_push_v1() from public, anon, authenticated, service_role;

drop trigger matches_enqueue_push on public.matches;
create trigger matches_enqueue_push after update of status, score_a, score_b on public.matches
for each row execute function private.enqueue_match_push_v1();

-- 6. Announcement idempotency (H9, F3) -------------------------------------------------
-- Same parameter names, so a two-argument named call still resolves.
-- Order: owner -> lock -> replay lookup (soft-deleted rows included) ->
-- not_published / body / daily limit -> insert. Same key and same body ->
-- replayed, no new outbox row, no daily-limit charge; same key and another
-- body -> client_key_conflict. Every parameter reference is qualified
-- (parameter names equal column names).
drop function public.post_announcement_v1(uuid,text);
create function public.post_announcement_v1(tournament_id uuid, body text, client_key uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  trimmed text := pg_catalog.btrim(post_announcement_v1.body, E' \t\n\r');
  new_id uuid;
  prior_id uuid;
  prior_body text;
  today date := (pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date;
begin
  if (select auth.uid()) is null or not exists (select 1 from public.tournaments as t
    where t.id = post_announcement_v1.tournament_id and t.owner_id = (select auth.uid())) then
    return '{"ok":false,"code":"not_found"}'::jsonb;
  end if;
  if not private.lock_owned_tournament(post_announcement_v1.tournament_id) then return '{"ok":false,"code":"not_found"}'::jsonb; end if;
  if post_announcement_v1.client_key is not null then
    select a.id, a.body into prior_id, prior_body from public.announcements as a
    where a.tournament_id = post_announcement_v1.tournament_id and a.client_key = post_announcement_v1.client_key;
    if prior_id is not null then
      if prior_body = trimmed then
        return pg_catalog.jsonb_build_object('ok', true, 'id', prior_id, 'replayed', true);
      end if;
      return '{"ok":false,"code":"client_key_conflict"}'::jsonb;
    end if;
  end if;
  if not exists (select 1 from public.tournaments as t where t.id = post_announcement_v1.tournament_id
    and t.is_public and t.published_at is not null)
  then return '{"ok":false,"code":"not_published"}'::jsonb; end if;
  -- Validate the original text too: trimming must not hide forbidden controls.
  if post_announcement_v1.body is null or pg_catalog.char_length(trimmed) not between 1 and 200
    or pg_catalog.replace(post_announcement_v1.body, E'\n', '') ~ '[[:cntrl:]]'
    or post_announcement_v1.body ~ U&'[\007F-\009F\202A-\202E\2066-\2069]'
  then return '{"ok":false,"code":"invalid_body"}'::jsonb; end if;
  if (select pg_catalog.count(*) from public.announcements as a where a.tournament_id = post_announcement_v1.tournament_id
    and a.created_at >= (today::timestamp at time zone 'Asia/Taipei')
    and a.created_at < ((today + 1)::timestamp at time zone 'Asia/Taipei')) >= 10
  then return '{"ok":false,"code":"daily_limit"}'::jsonb; end if;
  begin
    insert into public.announcements (tournament_id, body, created_by, client_key)
      values (post_announcement_v1.tournament_id, trimmed, (select auth.uid()), post_announcement_v1.client_key)
      returning announcements.id into new_id;
  exception when unique_violation then
    select a.id, a.body into prior_id, prior_body from public.announcements as a
    where a.tournament_id = post_announcement_v1.tournament_id and a.client_key = post_announcement_v1.client_key;
    if prior_id is null then raise; end if;
    if prior_body = trimmed then
      return pg_catalog.jsonb_build_object('ok', true, 'id', prior_id, 'replayed', true);
    end if;
    return '{"ok":false,"code":"client_key_conflict"}'::jsonb;
  end;
  insert into public.push_outbox (kind, tournament_id, announcement_id)
    values ('announcement', post_announcement_v1.tournament_id, new_id);
  return pg_catalog.jsonb_build_object('ok', true, 'id', new_id);
end;
$$;
revoke all on function public.post_announcement_v1(uuid,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.post_announcement_v1(uuid,text,uuid) to authenticated;

notify pgrst, 'reload schema';

reset lock_timeout;
