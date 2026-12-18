-- W7 (#585): enqueue next-match notifications for Swiss rounds 2 and later.
-- Revert W7 before M35 or M23: docs/rollback/swiss-match-advanced-push-down.sql.
set lock_timeout = '5s';
lock table public.matches in share row exclusive mode;

create function private.enqueue_swiss_match_advanced_push_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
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

    -- An INSERT has no OLD slots. On UPDATE, M23's candidate rule admits both
    -- teams together when either is new to a full pairing, and skips slot swaps.
    if tg_op = 'UPDATE' then
      if (new.team_a_id is not distinct from old.team_a_id or new.team_a_id is not distinct from old.team_b_id)
        and (new.team_b_id is not distinct from old.team_a_id or new.team_b_id is not distinct from old.team_b_id) then
        return null;
      end if;
    end if;

    -- The matches revision trigger and the Swiss RPC use the same tournament lock.
    day_start := ((pg_catalog.now() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei';
    day_end := (((pg_catalog.now() at time zone 'Asia/Taipei')::date) + 1)::timestamp at time zone 'Asia/Taipei';
    foreach candidate in array array[new.team_a_id, new.team_b_id] loop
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
alter function private.enqueue_swiss_match_advanced_push_v1() owner to postgres;
revoke all on function private.enqueue_swiss_match_advanced_push_v1() from public, anon, authenticated, service_role;

create trigger matches_enqueue_swiss_advanced_push_update
after update of team_a_id, team_b_id on public.matches
for each row
when (
  (old.team_a_id is distinct from new.team_a_id or old.team_b_id is distinct from new.team_b_id)
  and new.status = 'pending'
  and new.match_key ~ '^swiss:r([2-9]|[1-9][0-9]+):m[0-9]+$'
  and new.team_a_id is not null
  and new.team_b_id is not null
  and new.team_a_id is distinct from new.team_b_id
  and new.court_no is not null
  and new.scheduled_at is not null
)
execute function private.enqueue_swiss_match_advanced_push_v1();

create trigger matches_enqueue_swiss_advanced_push_insert
after insert on public.matches
for each row
when (
  new.status = 'pending'
  and new.match_key ~ '^swiss:r([2-9]|[1-9][0-9]+):m[0-9]+$'
  and new.team_a_id is not null
  and new.team_b_id is not null
  and new.team_a_id is distinct from new.team_b_id
  and new.court_no is not null
  and new.scheduled_at is not null
)
execute function private.enqueue_swiss_match_advanced_push_v1();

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
      or (o.kind = 'match_called' and m.status = 'pending' and m.team_a_id <> m.team_b_id
        and exists (select 1 from public.match_calls as c where c.match_id = m.id and c.tournament_id = t.id)
        and s.team_id in (m.team_a_id, m.team_b_id))
      or (o.kind = 'match_advanced' and m.status = 'pending'
        and (m.match_key ~ '^(se|de|gde|pl):' or m.match_key ~ '^swiss:r([2-9]|[1-9][0-9]+):m[0-9]+$')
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

create or replace function public.push_message_v1(p_outbox_id uuid)
returns table (kind text, tournament_code text, tournament_name text, match_id uuid, round_no integer,
  court_no integer, team_a_id uuid, team_a_name text, team_b_id uuid, team_b_name text,
  announcement_id uuid, announcement_body text, score_a integer, score_b integer,
  scheduled_at timestamptz, exact_time boolean, court_changed boolean, time_changed boolean,
  subject_team_id uuid)
language sql stable security definer set search_path = '' as $$
  select o.kind, t.public_slug, t.name, m.id, m.round_no, m.court_no,
    ta.id, ta.name, tb.id, tb.name, a.id, a.body, m.score_a, m.score_b,
    m.scheduled_at, m.exact_time,
    case when o.kind = 'match_changed' then m.court_no is distinct from o.prev_court_no
      when o.kind = 'match_called' then o.prev_court_no is not null and o.prev_court_no is distinct from m.court_no end,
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
      or (o.kind = 'match_called' and m.status = 'pending' and m.team_a_id <> m.team_b_id
        and exists (select 1 from public.match_calls as c where c.match_id = m.id and c.tournament_id = t.id)
        and ta.id is not null and tb.id is not null)
      or (o.kind = 'match_advanced' and m.status = 'pending'
        and (m.match_key ~ '^(se|de|gde|pl):' or m.match_key ~ '^swiss:r([2-9]|[1-9][0-9]+):m[0-9]+$')
        and m.team_a_id is distinct from m.team_b_id
        and o.team_id is not null and (o.team_id = m.team_a_id or o.team_id = m.team_b_id)
        and ((m.team_a_id is not null and m.team_b_id is not null)
          or m.court_no is not null or m.scheduled_at is not null)
        and (m.team_a_id is null or ta.id is not null) and (m.team_b_id is null or tb.id is not null)));
$$;
revoke all on function public.push_message_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.push_message_v1(uuid) to service_role;
alter function public.push_recipients_v1(uuid,uuid,integer) owner to postgres;
alter function public.push_message_v1(uuid) owner to postgres;

notify pgrst, 'reload schema';
reset lock_timeout;
