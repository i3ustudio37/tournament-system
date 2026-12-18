-- M22 (push B P5a, web v1.23.0): court/time change notifications.
-- Plan: docs/push-p5-change-notifications-plan.md §3 (approved 2026-10-23).
-- Rollback: docs/rollback/match-change-down-m22.sql.
--
-- Only the single-match adjustment adjust_match_v1 (the 7-parameter version
-- from 20260925140000_publish_locks_fix.sql) enqueues 'match_changed'. The
-- batch schedule writers do not (known limitation, plan §3.1). The 6-parameter
-- legacy adjust_match_v1 is not touched; its ACL stays empty.
--
-- Debounce: a change writes ONE open row per match (claimed_at and sent_at
-- empty) with not_before = now() + 2 minutes. Further changes merge into that
-- row, keep the first prev_court_no/prev_scheduled_at, and move not_before
-- later, but never past created_at + 10 minutes, and never once the minutely
-- job has already POSTed the row (dispatch_posts > 0). The AFTER INSERT
-- webhook skips rows with a not_before; the pg_cron job push-due-minutely
-- POSTs due rows instead, and claim_push_outbox_v1 refuses rows that are not
-- yet due. The job first finishes rows that can no longer be useful
-- ('expired' or 'undelivered'), so they stop holding the open slot.
--
-- Limits (counted under the tournament lock adjust_match_v1 already holds):
-- per match 3 and per tournament 60 'match_changed' rows a Taipei day, of any
-- status. A change that merges into an open row is not a new row.
--
-- Fail-soft (ADR 0018): the enqueue runs in its own exception block, so a
-- failing push write never fails the adjustment. Everything else in
-- adjust_match_v1 is the fix-migration text unchanged.
--
-- No BEGIN/COMMIT (scripts/pgtap-scan.mjs rejects top-level transaction
-- control); `supabase db push` applies the file in one transaction. Fixed
-- order: columns/CHECK/index -> webhook -> claim -> adjust -> recipients ->
-- message -> minutely job. No new grants to anon/authenticated; the minutely
-- helper has no grants at all (pg_cron runs it as its owner).
set lock_timeout = '5s';

lock table public.push_outbox in share row exclusive mode;

-- 1. Columns, CHECK constraints, open-row index ---------------------------------
-- The two named M20 constraints are replaced in place (the existing pgTAP pins
-- their names). push_outbox_kind_target_check now also says that not_before
-- and prev_* belong to 'match_changed' only, and that a 'match_changed' row
-- has a match, no announcement and a not_before.
alter table public.push_outbox
  add column not_before timestamptz,
  add column prev_court_no integer,
  add column prev_scheduled_at timestamptz,
  add column dispatch_posts smallint not null default 0;
alter table public.push_outbox
  drop constraint push_outbox_kind_allowed_check,
  drop constraint push_outbox_kind_target_check;
alter table public.push_outbox
  add constraint push_outbox_kind_allowed_check
    check (kind in ('match_started', 'announcement', 'match_result', 'match_changed')),
  add constraint push_outbox_kind_target_check
    check ((kind in ('match_started', 'match_result') and match_id is not null and announcement_id is null
        and not_before is null and prev_court_no is null and prev_scheduled_at is null)
      or (kind = 'match_changed' and match_id is not null and announcement_id is null and not_before is not null)
      or (kind = 'announcement' and announcement_id is not null and match_id is null
        and not_before is null and prev_court_no is null and prev_scheduled_at is null));

-- At most one not-yet-sent, not-yet-claimed change row per match. Finished
-- (sent_at) or claimed rows no longer hold the slot (plan PV1).
create unique index push_outbox_match_changed_open_idx on public.push_outbox (match_id)
  where kind = 'match_changed' and claimed_at is null and sent_at is null;

-- 2. Webhook: rows with a not_before wait for the minutely job ------------------
create or replace function private.dispatch_push_outbox_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
  dispatch_secret text;
  dispatch_url text;
begin
  if new.not_before is not null then return new; end if;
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

-- 3. Claim: an early call cannot claim a row before it is due --------------------
create or replace function public.claim_push_outbox_v1(p_outbox_id uuid)
returns setof public.push_outbox language sql volatile security definer set search_path = '' as $$
  update public.push_outbox as o set claimed_at = pg_catalog.clock_timestamp(), attempts = o.attempts + 1
  where o.id = p_outbox_id and o.sent_at is null and o.claimed_at is null
    and (o.not_before is null or o.not_before <= pg_catalog.clock_timestamp()) returning o.*;
$$;
revoke all on function public.claim_push_outbox_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_push_outbox_v1(uuid) to service_role;

-- 4. adjust_match_v1 (fix-migration text + the enqueue block) -------------------
create or replace function public.adjust_match_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_match_id uuid,
  p_expected_revision bigint,
  p_court_no integer,
  p_scheduled_at timestamptz,
  p_exact_time boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  current_revision bigint;
  next_revision bigint;
  marker text;
  match_row public.matches%rowtype;
  stage_division_id uuid;
  local_date date;
  local_minute integer;
  affected integer;
  change_day_start timestamptz;
  change_day_end timestamptz;
begin
  -- Do not let an unauthorised caller queue behind another tournament's lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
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
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if current_revision is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  if p_expected_revision >= 9223372036854775807
     or p_division_id is null
     or p_match_id is null
     or p_court_no is null or p_court_no < 1
     or p_scheduled_at is null
     or not pg_catalog.isfinite(p_scheduled_at)
     or pg_catalog.date_trunc('minute', p_scheduled_at) <> p_scheduled_at
     or p_exact_time is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select match.*
  into match_row
  from public.matches as match
  where match.id = p_match_id
    and match.tournament_id = p_tournament_id
    and match.division_id = p_division_id;

  if not found then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  select stage.division_id
  into stage_division_id
  from public.stages as stage
  where stage.id = match_row.stage_id
    and stage.tournament_id = p_tournament_id
    and stage.division_id = p_division_id
    and stage.division_id = match_row.division_id;

  if stage_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  -- This action only moves an already placed match and retains its trusted
  -- exact/estimated-time flag. Bye and placeholder rows have no placement.
  if match_row.court_no is null or match_row.scheduled_at is null
     or p_exact_time is distinct from match_row.exact_time then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  if not exists (
    select 1
    from public.division_courts as allocation
    where allocation.tournament_id = p_tournament_id
      and allocation.division_id = stage_division_id
      and allocation.court_no = p_court_no
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  local_date := (p_scheduled_at at time zone 'Asia/Taipei')::date;
  local_minute :=
    extract(hour from (p_scheduled_at at time zone 'Asia/Taipei'))::integer * 60
    + extract(minute from (p_scheduled_at at time zone 'Asia/Taipei'))::integer;

  if not exists (
    select 1
    from public.division_days as allocation
    join public.event_days as event_day
      on event_day.id = allocation.event_day_id
     and event_day.tournament_id = allocation.tournament_id
    where allocation.tournament_id = p_tournament_id
      and allocation.division_id = stage_division_id
      and event_day.day_date = local_date
      and local_minute >= coalesce(allocation.start_minute, event_day.start_minute)
      and local_minute < coalesce(allocation.end_minute, event_day.end_minute)
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  update public.matches as match
  set court_no = p_court_no,
      scheduled_at = p_scheduled_at,
      exact_time = p_exact_time
  where match.id = p_match_id
    and match.tournament_id = p_tournament_id
    and match.division_id = p_division_id;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception using errcode = '40001', message = 'adjust_match_v1 target CAS failed';
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'adjust_match_v1 revision invariant failed';
  end if;

  -- M22 (push B P5a): court/time change notification. match_row holds the
  -- values before the update above. Only a real court or time change of a
  -- pending, two-team match in a published tournament counts; exact_time
  -- alone never does. The tournament lock taken above serialises the limit
  -- counts. Any failure here is swallowed: the adjustment itself stands.
  begin
    if match_row.status = 'pending'
       and match_row.team_a_id is not null and match_row.team_b_id is not null
       and match_row.team_a_id <> match_row.team_b_id
       and match_row.court_no is not null and match_row.scheduled_at is not null
       and (match_row.court_no is distinct from p_court_no
         or match_row.scheduled_at is distinct from p_scheduled_at)
       and exists (
         select 1 from public.tournaments as t
         where t.id = p_tournament_id and t.is_public and t.published_at is not null
       )
    then
      change_day_start := ((pg_catalog.now() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei';
      change_day_end := (((pg_catalog.now() at time zone 'Asia/Taipei')::date) + 1)::timestamp at time zone 'Asia/Taipei';
      if exists (
           select 1 from public.push_outbox as o
           where o.match_id = p_match_id and o.kind = 'match_changed'
             and o.claimed_at is null and o.sent_at is null
         )
         or ((select pg_catalog.count(*) from public.push_outbox as o
              where o.match_id = p_match_id and o.kind = 'match_changed'
                and o.created_at >= change_day_start and o.created_at < change_day_end) < 3
           and (select pg_catalog.count(*) from public.push_outbox as o
              where o.tournament_id = p_tournament_id and o.kind = 'match_changed'
                and o.created_at >= change_day_start and o.created_at < change_day_end) < 60)
      then
        insert into public.push_outbox (kind, tournament_id, match_id, not_before, prev_court_no, prev_scheduled_at)
        values ('match_changed', p_tournament_id, p_match_id, pg_catalog.now() + interval '2 minutes',
          match_row.court_no, match_row.scheduled_at)
        on conflict (match_id) where kind = 'match_changed' and claimed_at is null and sent_at is null
        do update set not_before = case when push_outbox.dispatch_posts > 0 then push_outbox.not_before
          else least(excluded.not_before, push_outbox.created_at + interval '10 minutes') end;
      end if;
    end if;
  exception when others then
    null;
  end;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'revision', next_revision
  );
end;
$$;

revoke all on function public.adjust_match_v1(
  uuid, uuid, uuid, bigint, integer, timestamptz, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.adjust_match_v1(
  uuid, uuid, uuid, bigint, integer, timestamptz, boolean
) to authenticated;

-- 5. Recipients (M21 text + the match_changed branch) ----------------------------
-- A row whose court and time are back to prev_* has no recipients, so the
-- worker marks it skipped.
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
        and s.team_id in (m.team_a_id, m.team_b_id))
      or (o.kind = 'match_changed' and m.status = 'pending' and m.team_a_id <> m.team_b_id
        and (m.court_no is distinct from o.prev_court_no or m.scheduled_at is distinct from o.prev_scheduled_at)
        and s.team_id in (m.team_a_id, m.team_b_id)))
  group by d.install_id, d.expo_token, o.kind
  order by d.install_id
  limit case when p_limit between 1 and 500 then p_limit else 500 end;
$$;
revoke all on function public.push_recipients_v1(uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.push_recipients_v1(uuid,uuid,integer) to service_role;

-- 6. Message: four columns at the END (drop + create; existing columns keep
-- their order and names). scheduled_at/exact_time are the current values.
-- court_changed/time_changed say which of the two differs from prev_* for a
-- 'match_changed' row (null for every other kind), so the text can name only
-- the changed item without exposing prev_* values. drop + create resets the
-- ACL and applies default privileges, so every grant is restated.
drop function public.push_message_v1(uuid);
create function public.push_message_v1(p_outbox_id uuid)
returns table (kind text, tournament_code text, tournament_name text, match_id uuid, round_no integer,
  court_no integer, team_a_id uuid, team_a_name text, team_b_id uuid, team_b_name text,
  announcement_id uuid, announcement_body text, score_a integer, score_b integer,
  scheduled_at timestamptz, exact_time boolean, court_changed boolean, time_changed boolean)
language sql stable security definer set search_path = '' as $$
  select o.kind, t.public_slug, t.name, m.id, m.round_no, m.court_no,
    ta.id, ta.name, tb.id, tb.name, a.id, a.body, m.score_a, m.score_b,
    m.scheduled_at, m.exact_time,
    case when o.kind = 'match_changed' then m.court_no is distinct from o.prev_court_no end,
    case when o.kind = 'match_changed' then m.scheduled_at is distinct from o.prev_scheduled_at end
  from public.push_outbox as o
  join public.tournaments as t on t.id = o.tournament_id and t.is_public and t.published_at is not null
  left join public.matches as m on m.id = o.match_id and m.tournament_id = t.id
  left join public.teams as ta on ta.id = m.team_a_id and ta.tournament_id = t.id
  left join public.teams as tb on tb.id = m.team_b_id and tb.tournament_id = t.id
  left join public.announcements as a on a.id = o.announcement_id and a.tournament_id = t.id
  where o.id = p_outbox_id and o.claimed_at is not null and o.sent_at is null
    and ((o.kind = 'announcement' and a.id is not null and a.deleted_at is null)
      or (o.kind = 'match_started' and m.status = 'playing' and m.team_a_id <> m.team_b_id
        and ta.id is not null and tb.id is not null)
      or (o.kind = 'match_result' and m.status = 'done' and m.team_a_id <> m.team_b_id
        and ta.id is not null and tb.id is not null)
      or (o.kind = 'match_changed' and m.status = 'pending' and m.team_a_id <> m.team_b_id
        and ta.id is not null and tb.id is not null
        and (m.court_no is distinct from o.prev_court_no or m.scheduled_at is distinct from o.prev_scheduled_at)));
$$;
revoke all on function public.push_message_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.push_message_v1(uuid) to service_role;

-- 7. Minutely job --------------------------------------------------------------
-- First finish open change rows that can no longer help (whatever their
-- dispatch_posts): three POSTs and still unclaimed 15 minutes after
-- not_before -> 'undelivered'; otherwise unclaimed 15 minutes after
-- not_before, or the match time has passed -> 'expired'. Then POST up to 200
-- due rows, oldest not_before first. Each row has its own exception block, and
-- the POST its own nested one, so one failing row never stops the others; a
-- failed POST still counts towards dispatch_posts. No SQLERRM is kept: it can
-- contain credentials (same reason as M13 dispatch_push_outbox_v1).
create function private.dispatch_due_push_v1()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  stamp timestamptz := pg_catalog.now();
  dispatch_secret text;
  dispatch_url text;
  due record;
begin
  update public.push_outbox as o
  set sent_at = stamp,
      last_error = case when o.dispatch_posts >= 3 and o.not_before < stamp - interval '15 minutes'
        then 'undelivered' else 'expired' end
  where o.kind = 'match_changed' and o.claimed_at is null and o.sent_at is null
    and (o.not_before < stamp - interval '15 minutes'
      or exists (select 1 from public.matches as m where m.id = o.match_id and m.scheduled_at <= stamp));

  select s.decrypted_secret into dispatch_secret from vault.decrypted_secrets as s where s.name = 'push_dispatch_secret';
  select s.decrypted_secret into dispatch_url from vault.decrypted_secrets as s where s.name = 'push_dispatch_url';
  if coalesce(dispatch_secret, '') = '' or coalesce(dispatch_url, '') = '' then return; end if;

  for due in
    select o.id from public.push_outbox as o
    where o.kind = 'match_changed' and o.not_before <= stamp and o.claimed_at is null and o.sent_at is null
      and o.dispatch_posts < 3
    order by o.not_before, o.id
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
exception when others then
  -- Deliberately no log, SQLERRM or last_error: they can contain credentials.
  return;
end;
$$;
revoke all on function private.dispatch_due_push_v1() from public, anon, authenticated, service_role;
select cron.schedule('push-due-minutely', '* * * * *', 'select private.dispatch_due_push_v1();');

-- 8. cleanup_push_v1 is unchanged: it deletes push_outbox rows of every kind
-- 30 days after created_at, which covers 'match_changed'.

notify pgrst, 'reload schema';

reset lock_timeout;
