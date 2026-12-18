-- M23 (push B P5b, web v1.24.0): next match notifications ('match_advanced').
-- Plan: docs/push-p5b-next-match-plan.md §3 (approved 2026-10-23).
-- Rollback: docs/rollback/match-advanced-down-m23.sql (run it BEFORE
-- docs/rollback/match-change-down-m22.sql when going back further).
--
-- A team that newly enters a pending knockout or placement match (match_key
-- se:/de:/gde:/pl:, an allow-list) of a public, published tournament gets one
-- 'match_advanced' row; so does the team already in that match when its
-- opponent arrives or changes (plan §6 Q2 = A). The enqueue is an AFTER UPDATE
-- OF team_a_id, team_b_id trigger on public.matches, so every writer that
-- fills a slot (apply/override/revert, redraw, score correction downstream
-- fills) is covered without touching those function bodies. INSERT (schedule
-- builds, Swiss rounds) and DELETE never enqueue; swiss: and rr: keys are not
-- on the allow-list, so the Swiss reserved-row UPDATE does not enqueue either.
--
-- Candidate rules always use IS DISTINCT FROM (plan P5B-SR-04): a cleared slot,
-- an A/B swap inside the match, old = new, and two equal slots never enqueue.
--
-- Debounce: one open row per (match, team) with not_before = now() + 2
-- minutes; a repeat merges into that row and moves not_before later, never past
-- created_at + 10 minutes and never once the minutely job has POSTed the row
-- (same rules as M22 'match_changed').
--
-- Limits: per team 10 and per tournament 300 'match_advanced' rows a Taipei
-- day, of any status. A repeat that merges into an open row is not a new row.
-- Exact limits: every slot writer already holds the tournament advisory lock
-- (private.lock_owned_tournament) when the trigger runs, so the trigger takes
-- no lock of its own.
--
-- Send-time recheck: recipients and message only answer while the team is
-- still in the match, the match is still pending and not a bye shape (no
-- opponent, no court, no time). The minutely job finishes a 'match_advanced'
-- row only 15 minutes after not_before, never because the estimated match
-- time has passed (plan P5B-SR-06); a started match fails the pending check.
--
-- Fail-soft (ADR 0018): the trigger body runs in its own exception block, so a
-- failing push write never fails an advancement, redraw or correction. No
-- SQLERRM is kept.
--
-- No BEGIN/COMMIT (scripts/pgtap-scan.mjs rejects top-level transaction
-- control); `supabase db push` applies the file in one transaction. Lock order
-- matches the runtime order (matches before push_outbox, plan P5B-SR-02).
-- Fixed order: column/CHECK/index -> trigger -> recipients -> message ->
-- minutely job. Webhook, claim, adjust_match_v1 and cleanup_push_v1 are
-- unchanged. No new grants to anon/authenticated; the trigger function has
-- no grants at all.
set lock_timeout = '5s';

lock table public.matches, public.teams, public.push_outbox in share row exclusive mode;

-- 1. Column, CHECK constraints, indexes -------------------------------------------
-- The two named constraints are replaced in place (pgTAP pins their names).
-- team_id belongs to 'match_advanced' only; the three older kinds keep their
-- M22 conditions plus team_id is null.
alter table public.push_outbox
  add column team_id uuid,
  add constraint push_outbox_team_fkey foreign key (tournament_id, team_id)
    references public.teams (tournament_id, id) on delete cascade;
alter table public.push_outbox
  drop constraint push_outbox_kind_allowed_check,
  drop constraint push_outbox_kind_target_check;
alter table public.push_outbox
  add constraint push_outbox_kind_allowed_check
    check (kind in ('match_started', 'announcement', 'match_result', 'match_changed', 'match_advanced')),
  add constraint push_outbox_kind_target_check
    check ((kind in ('match_started', 'match_result') and match_id is not null and announcement_id is null
        and not_before is null and prev_court_no is null and prev_scheduled_at is null and team_id is null)
      or (kind = 'match_changed' and match_id is not null and announcement_id is null and not_before is not null
        and team_id is null)
      or (kind = 'match_advanced' and match_id is not null and team_id is not null and not_before is not null
        and announcement_id is null and prev_court_no is null and prev_scheduled_at is null)
      or (kind = 'announcement' and announcement_id is not null and match_id is null
        and not_before is null and prev_court_no is null and prev_scheduled_at is null and team_id is null));

-- At most one not-yet-sent, not-yet-claimed next-match row per (match, team).
create unique index push_outbox_match_advanced_open_idx on public.push_outbox (match_id, team_id)
  where kind = 'match_advanced' and claimed_at is null and sent_at is null;
-- Per-team limit count and the teams FK cascade (plan P5B-SR-09).
create index push_outbox_team_idx on public.push_outbox (tournament_id, team_id, created_at)
  where team_id is not null;

-- 2. Enqueue trigger -------------------------------------------------------------
-- The cheap guards live in the trigger WHEN clause (plan P5B-SR-07); only
-- matching rows enter the function and its exception block. Candidates:
--   * a team in a new slot that was in neither old slot (newly entered);
--   * a team present before and after whose new opponent is a team that was in
--     neither old slot (opponent arrived or changed).
-- The two sets are disjoint and the WHEN clause keeps the new slots different,
-- so one INSERT never hits the same ON CONFLICT target twice. Limit counts see
-- rows inserted earlier in the same transaction.
create function private.enqueue_match_advanced_push_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
  candidates uuid[] := '{}'::uuid[];
  candidate uuid;
  day_start timestamptz;
  day_end timestamptz;
begin
  begin
    if not exists (
      select 1 from public.tournaments as t
      where t.id = new.tournament_id and t.is_public and t.published_at is not null
    ) then
      return null;
    end if;

    if new.team_a_id is not null
       and new.team_a_id is distinct from old.team_a_id and new.team_a_id is distinct from old.team_b_id then
      candidates := candidates || new.team_a_id;
    end if;
    if new.team_b_id is not null
       and new.team_b_id is distinct from old.team_a_id and new.team_b_id is distinct from old.team_b_id then
      candidates := candidates || new.team_b_id;
    end if;
    if new.team_a_id is not null
       and (new.team_a_id is not distinct from old.team_a_id or new.team_a_id is not distinct from old.team_b_id)
       and new.team_b_id is not null
       and new.team_b_id is distinct from old.team_a_id and new.team_b_id is distinct from old.team_b_id then
      candidates := candidates || new.team_a_id;
    end if;
    if new.team_b_id is not null
       and (new.team_b_id is not distinct from old.team_a_id or new.team_b_id is not distinct from old.team_b_id)
       and new.team_a_id is not null
       and new.team_a_id is distinct from old.team_a_id and new.team_a_id is distinct from old.team_b_id then
      candidates := candidates || new.team_b_id;
    end if;
    if pg_catalog.cardinality(candidates) = 0 then
      return null;
    end if;

    day_start := ((pg_catalog.now() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei';
    day_end := (((pg_catalog.now() at time zone 'Asia/Taipei')::date) + 1)::timestamp at time zone 'Asia/Taipei';
    foreach candidate in array candidates loop
      if exists (
           select 1 from public.push_outbox as o
           where o.match_id = new.id and o.team_id = candidate and o.kind = 'match_advanced'
             and o.claimed_at is null and o.sent_at is null
         )
         or ((select pg_catalog.count(*) from public.push_outbox as o
              where o.tournament_id = new.tournament_id and o.team_id = candidate and o.kind = 'match_advanced'
                and o.created_at >= day_start and o.created_at < day_end) < 10
           and (select pg_catalog.count(*) from public.push_outbox as o
              where o.tournament_id = new.tournament_id and o.team_id is not null and o.kind = 'match_advanced'
                and o.created_at >= day_start and o.created_at < day_end) < 300)
      then
        insert into public.push_outbox (kind, tournament_id, match_id, team_id, not_before)
        values ('match_advanced', new.tournament_id, new.id, candidate, pg_catalog.now() + interval '2 minutes')
        on conflict (match_id, team_id) where kind = 'match_advanced' and claimed_at is null and sent_at is null
        do update set not_before = case when push_outbox.dispatch_posts > 0 then push_outbox.not_before
          else least(excluded.not_before, push_outbox.created_at + interval '10 minutes') end;
      end if;
    end loop;
  exception when others then
    -- Deliberately no log or SQLERRM (ADR 0018): the slot write itself stands.
    null;
  end;
  return null;
end;
$$;
revoke all on function private.enqueue_match_advanced_push_v1() from public, anon, authenticated, service_role;

create trigger matches_enqueue_advanced_push
after update of team_a_id, team_b_id on public.matches
for each row
when (
  (old.team_a_id is distinct from new.team_a_id or old.team_b_id is distinct from new.team_b_id)
  and new.status = 'pending'
  and new.match_key ~ '^(se|de|gde|pl):'
  and new.team_a_id is distinct from new.team_b_id
)
execute function private.enqueue_match_advanced_push_v1();

-- 3. Recipients (M22 text + the match_advanced branch) ----------------------------
-- Only devices following the row's own team, and only while that team is still
-- in the pending match and the match is not a bye shape (no opponent, no court,
-- no time). Otherwise there are no recipients and the worker marks it skipped.
-- team_ids is {o.team_id} for this kind (s.team_id = o.team_id).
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
        and s.team_id in (m.team_a_id, m.team_b_id))
      or (o.kind = 'match_advanced' and m.status = 'pending' and m.match_key ~ '^(se|de|gde|pl):'
        and m.team_a_id is distinct from m.team_b_id
        and o.team_id is not null and (o.team_id = m.team_a_id or o.team_id = m.team_b_id)
        and ((m.team_a_id is not null and m.team_b_id is not null)
          or m.court_no is not null or m.scheduled_at is not null)
        and s.team_id = o.team_id))
  group by d.install_id, d.expo_token, o.kind
  order by d.install_id
  limit case when p_limit between 1 and 500 then p_limit else 500 end;
$$;
revoke all on function public.push_recipients_v1(uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.push_recipients_v1(uuid,uuid,integer) to service_role;

-- 4. Message: one column at the END (drop + create; existing columns keep their
-- order and names). subject_team_id is the row's team for 'match_advanced'
-- (null for every other kind); it may sit in slot A or slot B, and the other
-- slot may be empty. The branch uses the recipients conditions, plus a name
-- for every non-empty slot. drop + create resets the ACL and applies default
-- privileges, so every grant is restated.
drop function public.push_message_v1(uuid);
create function public.push_message_v1(p_outbox_id uuid)
returns table (kind text, tournament_code text, tournament_name text, match_id uuid, round_no integer,
  court_no integer, team_a_id uuid, team_a_name text, team_b_id uuid, team_b_name text,
  announcement_id uuid, announcement_body text, score_a integer, score_b integer,
  scheduled_at timestamptz, exact_time boolean, court_changed boolean, time_changed boolean,
  subject_team_id uuid)
language sql stable security definer set search_path = '' as $$
  select o.kind, t.public_slug, t.name, m.id, m.round_no, m.court_no,
    ta.id, ta.name, tb.id, tb.name, a.id, a.body, m.score_a, m.score_b,
    m.scheduled_at, m.exact_time,
    case when o.kind = 'match_changed' then m.court_no is distinct from o.prev_court_no end,
    case when o.kind = 'match_changed' then m.scheduled_at is distinct from o.prev_scheduled_at end,
    case when o.kind = 'match_advanced' then o.team_id end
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
        and (m.court_no is distinct from o.prev_court_no or m.scheduled_at is distinct from o.prev_scheduled_at))
      or (o.kind = 'match_advanced' and m.status = 'pending' and m.match_key ~ '^(se|de|gde|pl):'
        and m.team_a_id is distinct from m.team_b_id
        and o.team_id is not null and (o.team_id = m.team_a_id or o.team_id = m.team_b_id)
        and ((m.team_a_id is not null and m.team_b_id is not null)
          or m.court_no is not null or m.scheduled_at is not null)
        and (m.team_a_id is null or ta.id is not null) and (m.team_b_id is null or tb.id is not null)));
$$;
revoke all on function public.push_message_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.push_message_v1(uuid) to service_role;

-- 5. Minutely job (M22 text; only the two kind conditions change) ----------------
-- Finishing: 'match_changed' keeps the M22 rule (15 minutes after not_before,
-- or the match time has passed); 'match_advanced' only 15 minutes after
-- not_before (plan P5B-SR-06). 'undelivered' is the same for both. The loop
-- POSTs due rows of both kinds. The cron job push-due-minutely already calls
-- this function and is not rescheduled; create or replace keeps the empty ACL,
-- which is restated anyway.
create or replace function private.dispatch_due_push_v1()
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
  where o.kind in ('match_changed', 'match_advanced') and o.claimed_at is null and o.sent_at is null
    and (o.not_before < stamp - interval '15 minutes'
      or (o.kind = 'match_changed' and exists (select 1 from public.matches as m
        where m.id = o.match_id and m.scheduled_at <= stamp)));

  select s.decrypted_secret into dispatch_secret from vault.decrypted_secrets as s where s.name = 'push_dispatch_secret';
  select s.decrypted_secret into dispatch_url from vault.decrypted_secrets as s where s.name = 'push_dispatch_url';
  if coalesce(dispatch_secret, '') = '' or coalesce(dispatch_url, '') = '' then return; end if;

  for due in
    select o.id from public.push_outbox as o
    where o.kind in ('match_changed', 'match_advanced') and o.not_before <= stamp and o.claimed_at is null and o.sent_at is null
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

-- 6. cleanup_push_v1 is unchanged: it deletes push_outbox rows of every kind
-- 30 days after created_at, which covers 'match_advanced'.

notify pgrst, 'reload schema';

reset lock_timeout;
