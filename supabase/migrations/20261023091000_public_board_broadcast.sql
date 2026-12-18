-- M18b (#181, slice S2): live updates of /p/<code> become a private broadcast
-- notification instead of `postgres_changes` on the child tables.
-- Plan: docs/public-board-181-plan.md §3 S2 (dispositions R6, R7 in §12).
-- Rollback: docs/rollback/public-board-broadcast-down-m18b.sql. That script has
-- NO website dependency: if organiser writes to matches/stages ever fail
-- because of this migration, run it alone, immediately (plan §4, §5).
--
-- What it adds (nothing else is changed):
--   * private.public_board_topic_ok(text): may the caller read topic
--     `board:<code>`? Only when <code> is a well-formed code (the M16a guard)
--     of a tournament that is public right now.
--   * one SELECT policy on realtime.messages, to anon and authenticated, using
--     that check. Realtime authorises a private channel join by this policy,
--     so a viewer can only join `board:<code>` of a public tournament.
--     There is deliberately NO insert policy: clients cannot send on the
--     private channel. No USAGE on schema private is granted (the stored
--     policy calls the function by OID, so only EXECUTE is checked, as with
--     private.tournament_is_public). RLS on realtime.messages is already
--     enabled by Supabase; this file does not alter the table.
--   * private.public_board_send_v1(topic): the only caller of realtime.send.
--     A postgres-owned wrapper so that tests can replace it (realtime.send is
--     not owned by postgres) — plan R7, the same shape as
--     private.push_http_post_v1 (M13).
--   * private.notify_public_board(): statement-level trigger function on
--     matches and stages. Per statement it sends one empty `changed` message
--     per PUBLIC tournament touched, and nothing for any other tournament.
--     The payload carries no data; the page refetches through
--     get_public_board_v1 (M18a). The whole body is wrapped in
--     `exception when others` → WARNING (plan R6): a failed notification
--     never fails the organiser's statement.
--   * six statement triggers (AFTER INSERT / UPDATE / DELETE on matches and
--     stages). PostgreSQL does not allow transition tables on a multi-event
--     trigger, hence one trigger per event.
--
-- Single transaction (supabase db push runs each file in one); the lock
-- timeout keeps CREATE TRIGGER from queueing behind long writes on
-- matches/stages.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Topic check used by the realtime.messages policy.
-- ---------------------------------------------------------------------------
create or replace function private.public_board_topic_ok(p_topic text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_slug text;
begin
  -- Anchored prefix: the topic must start with exactly `board:`.
  if p_topic is null or pg_catalog.left(p_topic, 6) <> 'board:' then
    return false;
  end if;

  v_slug := pg_catalog.substr(p_topic, 7);

  -- The same guard as M16a (20261022090000_public_tournament_rpc.sql): a
  -- string that cannot be a code is refused before any table is read.
  if v_slug is null
     or pg_catalog.length(v_slug) > 64
     or v_slug !~ '^[a-z0-9-]{6,64}$' then
    return false;
  end if;

  return exists (
    select 1
    from public.tournaments as tournament
    where tournament.public_slug = v_slug
      and tournament.is_public
  );
end;
$$;

alter function private.public_board_topic_ok(text) owner to postgres;
revoke all on function private.public_board_topic_ok(text)
  from public, anon, authenticated, service_role;
grant execute on function private.public_board_topic_ok(text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- The only caller of realtime.send (plan R7).
-- ---------------------------------------------------------------------------
create or replace function private.public_board_send_v1(topic text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', topic, true);
end;
$$;

alter function private.public_board_send_v1(text) owner to postgres;
revoke all on function private.public_board_send_v1(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Statement-level trigger function on matches and stages.
-- ---------------------------------------------------------------------------
create or replace function private.notify_public_board()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug text;
begin
  -- Plan R6: nothing in here may fail the organiser's statement.
  begin
    if tg_op = 'INSERT' then
      for v_slug in
        select tournament.public_slug
        from public.tournaments as tournament
        where tournament.is_public
          and tournament.public_slug is not null
          and tournament.id in (select changed.tournament_id from new_rows as changed)
        order by tournament.public_slug
      loop
        perform private.public_board_send_v1('board:' || v_slug);
      end loop;
    elsif tg_op = 'UPDATE' then
      for v_slug in
        select tournament.public_slug
        from public.tournaments as tournament
        where tournament.is_public
          and tournament.public_slug is not null
          and tournament.id in (
            select changed.tournament_id from new_rows as changed
            union
            select changed.tournament_id from old_rows as changed
          )
        order by tournament.public_slug
      loop
        perform private.public_board_send_v1('board:' || v_slug);
      end loop;
    elsif tg_op = 'DELETE' then
      for v_slug in
        select tournament.public_slug
        from public.tournaments as tournament
        where tournament.is_public
          and tournament.public_slug is not null
          and tournament.id in (select changed.tournament_id from old_rows as changed)
        order by tournament.public_slug
      loop
        perform private.public_board_send_v1('board:' || v_slug);
      end loop;
    end if;
  exception when others then
    raise warning 'notify_public_board: % (SQLSTATE %)', sqlerrm, sqlstate;
  end;

  return null;
end;
$$;

alter function private.notify_public_board() owner to postgres;
-- Triggers run their function without checking the writer's EXECUTE right.
revoke execute on function private.notify_public_board()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Six statement triggers.
-- ---------------------------------------------------------------------------
drop trigger if exists matches_notify_public_board_insert on public.matches;
create trigger matches_notify_public_board_insert
  after insert on public.matches
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists matches_notify_public_board_update on public.matches;
create trigger matches_notify_public_board_update
  after update on public.matches
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists matches_notify_public_board_delete on public.matches;
create trigger matches_notify_public_board_delete
  after delete on public.matches
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stages_notify_public_board_insert on public.stages;
create trigger stages_notify_public_board_insert
  after insert on public.stages
  referencing new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stages_notify_public_board_update on public.stages;
create trigger stages_notify_public_board_update
  after update on public.stages
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.notify_public_board();

drop trigger if exists stages_notify_public_board_delete on public.stages;
create trigger stages_notify_public_board_delete
  after delete on public.stages
  referencing old table as old_rows
  for each statement execute function private.notify_public_board();

-- ---------------------------------------------------------------------------
-- Read policy for the private `board:<code>` channel. No insert policy.
-- ---------------------------------------------------------------------------
drop policy if exists public_board_broadcast_read on realtime.messages;
create policy public_board_broadcast_read
  on realtime.messages
  for select
  to anon, authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and private.public_board_topic_ok((select realtime.topic()))
  );
