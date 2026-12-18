-- M39: only undeleted announcements consume the Taipei daily quota; no total cap.
set lock_timeout = '5s';
create or replace function public.post_announcement_v1(tournament_id uuid, body text, client_key uuid default null)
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
    and a.deleted_at is null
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
