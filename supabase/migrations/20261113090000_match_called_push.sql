-- M35: S8a match_called push (docs/control-board-s8-plan.md §9.1).
-- Roll back M35 BEFORE M32 and every earlier push rollback. M33 also precedes M32.
-- Rollback: docs/rollback/match-called-down-m35.sql. No existing push rules change.
set lock_timeout = '5s';
lock table public.matches, public.match_calls, public.push_outbox in share row exclusive mode;
alter table public.push_outbox
  drop constraint push_outbox_kind_allowed_check,
  drop constraint push_outbox_kind_target_check;
alter table public.push_outbox
  add constraint push_outbox_kind_allowed_check
    check (kind in ('match_started', 'announcement', 'match_result', 'match_changed', 'match_advanced', 'match_called')),
  add constraint push_outbox_kind_target_check
    check ((kind in ('match_started', 'match_result') and match_id is not null and announcement_id is null
        and not_before is null and prev_court_no is null and prev_scheduled_at is null and team_id is null)
      or (kind = 'match_changed' and match_id is not null and announcement_id is null and not_before is not null
        and team_id is null)
      or (kind = 'match_advanced' and match_id is not null and team_id is not null and not_before is not null
        and announcement_id is null and prev_court_no is null and prev_scheduled_at is null)
      or (kind = 'match_called' and match_id is not null and announcement_id is null
        and team_id is null and not_before is null and prev_scheduled_at is null)
      or (kind = 'announcement' and announcement_id is not null and match_id is null
        and not_before is null and prev_court_no is null and prev_scheduled_at is null and team_id is null));
create unique index push_outbox_match_called_open_idx on public.push_outbox(match_id)
  where kind = 'match_called' and claimed_at is null and sent_at is null;
create index push_outbox_match_called_count_idx on public.push_outbox(match_id, created_at) where kind = 'match_called';

create function private.enqueue_match_called_push_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
  tournament uuid;
  day_start timestamptz := ((pg_catalog.now() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei';
begin
  begin
    select m.tournament_id into tournament
    from public.tournaments as t
    join public.matches as m on m.id = new.match_id and m.tournament_id = new.tournament_id
    where t.id = m.tournament_id and t.is_public and t.published_at is not null
      and m.status = 'pending' and m.team_a_id <> m.team_b_id;
    if tournament is null then return null; end if;
    -- Both call RPCs already hold the tournament advisory lock.
    if (select pg_catalog.count(*) from public.push_outbox as o
      where o.match_id = new.match_id and o.kind = 'match_called'
        and o.created_at >= day_start and o.created_at < day_start + interval '1 day') < 3 then
      insert into public.push_outbox(kind, tournament_id, match_id, prev_court_no)
      values ('match_called', tournament, new.match_id, new.original_court_no)
      on conflict (match_id) where kind = 'match_called' and claimed_at is null and sent_at is null do nothing;
    end if;
  exception when others then null;
  end;
  return null;
end;
$$;
alter function private.enqueue_match_called_push_v1() owner to postgres;
revoke all on function private.enqueue_match_called_push_v1() from public, anon, authenticated, service_role;
create trigger match_calls_enqueue_push after insert on public.match_calls
for each row execute function private.enqueue_match_called_push_v1();

create function private.cancel_match_called_push_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
begin
  begin
    update public.push_outbox set sent_at = pg_catalog.now(), last_error = 'cancelled', claim_token = null
    where kind = 'match_called' and match_id = old.match_id and sent_at is null;
  exception when others then null;
  end;
  return null;
end;
$$;
alter function private.cancel_match_called_push_v1() owner to postgres;
revoke all on function private.cancel_match_called_push_v1() from public, anon, authenticated, service_role;
create trigger match_calls_cancel_push after delete on public.match_calls
for each row execute function private.cancel_match_called_push_v1();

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
      or (o.kind = 'match_advanced' and m.status = 'pending' and m.match_key ~ '^(se|de|gde|pl):'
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
