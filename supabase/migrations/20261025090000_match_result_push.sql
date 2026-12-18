-- M20 (push B P3, web v1.21.0): match result notifications.
-- Plan: docs/match-result-push-p3-plan.md (v3, Q1=B neutral text, Q2=A one
-- send per match, Q3=A no App change). Rollback:
-- docs/rollback/match-result-down-m20.sql.
--
-- A match that goes pending|playing -> done (score saved, or forfeit) writes
-- ONE 'match_result' row to push_outbox, with the same team and tournament
-- conditions as 'match_started'. The partial unique index keeps it at one row
-- per match, so done -> playing -> done never sends twice; done -> done
-- (score correction) never fires. Recipients are the devices that follow one
-- of the two teams, exactly like 'match_started'. push_message_v1 gains
-- score_a/score_b at the END of its result table (drop + create; existing
-- columns keep their order and names). Both RPCs re-check m.status = 'done'
-- right before sending, so a match moved back to playing is skipped.
--
-- Fail-soft (ADR 0018): the result-branch insert runs in its own
-- exception block, so a failing push write can never fail scoring. The
-- match_started branch is unchanged.
--
-- No BEGIN/COMMIT (scripts/pgtap-scan.mjs rejects top-level transaction
-- control); `supabase db push` applies each file in one transaction, so the
-- whole file is atomic. Fixed order: CHECK -> index -> enqueue -> recipients
-- -> message. No new grants to anon/authenticated; service_role keeps execute
-- on push_recipients_v1 and push_message_v1 only.
set lock_timeout = '5s';

lock table public.push_outbox in share row exclusive mode;

-- 1. CHECK constraints: match_result binds to a match like match_started.
-- The M13 constraints were unnamed (push_outbox_kind_check, push_outbox_check);
-- the new ones are named so the swap is visible.
alter table public.push_outbox
  drop constraint push_outbox_kind_check,
  drop constraint push_outbox_check;
alter table public.push_outbox
  add constraint push_outbox_kind_allowed_check
    check (kind in ('match_started', 'announcement', 'match_result')),
  add constraint push_outbox_kind_target_check
    check ((kind in ('match_started', 'match_result') and match_id is not null and announcement_id is null)
      or (kind = 'announcement' and announcement_id is not null and match_id is null));

-- 2. One result row per match (Q2=A: never resend).
create unique index push_outbox_match_result_idx on public.push_outbox (match_id) where kind = 'match_result';

-- 3. Trigger function. The match_started branch is the M13 text unchanged.
create or replace function private.enqueue_match_push_v1()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
begin
  if old.status = 'pending' and new.status = 'playing' and new.team_a_id is not null
    and new.team_b_id is not null and new.team_a_id <> new.team_b_id
    and exists (select 1 from public.tournaments as t where t.id = new.tournament_id and t.is_public and t.published_at is not null)
  then
    insert into public.push_outbox (kind, tournament_id, match_id)
    values ('match_started', new.tournament_id, new.id) on conflict do nothing;
  end if;
  if old.status in ('pending', 'playing') and new.status = 'done' and new.team_a_id is not null
    and new.team_b_id is not null and new.team_a_id <> new.team_b_id
    and exists (select 1 from public.tournaments as t where t.id = new.tournament_id and t.is_public and t.published_at is not null)
  then
    begin
      insert into public.push_outbox (kind, tournament_id, match_id)
      values ('match_result', new.tournament_id, new.id) on conflict do nothing;
    exception when others then
      null;
    end;
  end if;
  return new;
end;
$$;
revoke all on function private.enqueue_match_push_v1() from public, anon, authenticated, service_role;

-- 4. Recipients: return type unchanged, so create or replace keeps the ACL;
-- it is restated anyway. M19 conditions (deleted_at) are kept.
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
        and s.team_id in (m.team_a_id, m.team_b_id))
      or (o.kind = 'match_result' and m.status = 'done' and m.team_a_id <> m.team_b_id
        and s.team_id in (m.team_a_id, m.team_b_id)))
  group by d.install_id, d.expo_token, o.kind
  order by d.install_id
  limit case when p_limit between 1 and 500 then p_limit else 500 end;
$$;
revoke all on function public.push_recipients_v1(uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.push_recipients_v1(uuid,uuid,integer) to service_role;

-- 5. Message: the result table grows (score_a, score_b at the end), which
-- needs drop + create. That resets the ACL and applies default privileges,
-- so every attribute and grant is restated.
drop function public.push_message_v1(uuid);
create function public.push_message_v1(p_outbox_id uuid)
returns table (kind text, tournament_code text, tournament_name text, match_id uuid, round_no integer,
  court_no integer, team_a_id uuid, team_a_name text, team_b_id uuid, team_b_name text,
  announcement_id uuid, announcement_body text, score_a integer, score_b integer)
language sql stable security definer set search_path = '' as $$
  select o.kind, t.public_slug, t.name, m.id, m.round_no, m.court_no,
    ta.id, ta.name, tb.id, tb.name, a.id, a.body, m.score_a, m.score_b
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
        and ta.id is not null and tb.id is not null));
$$;
revoke all on function public.push_message_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.push_message_v1(uuid) to service_role;

notify pgrst, 'reload schema';

reset lock_timeout;
