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
