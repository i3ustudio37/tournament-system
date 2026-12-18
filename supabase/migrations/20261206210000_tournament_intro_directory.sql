-- #573 L4. The v1 directory and board functions retain their existing contracts.
-- These anonymous projections require no additional grants on the source tables.
create or replace function public.list_tournament_directory_v2(
  p_query text default '',
  p_when text default 'ongoing',
  p_limit integer default 20,
  p_offset integer default 0,
  p_include_registration boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  query_text text := pg_catalog.btrim(p_query);
  moment constant timestamptz := pg_catalog.statement_timestamp();
  today date := (moment at time zone 'Asia/Taipei')::date;
  result jsonb;
begin
  if p_query is null or pg_catalog.char_length(query_text) > 100
    or p_query ~ '[[:cntrl:]]' or p_query ~ U&'[\007F-\009F]'
    or p_when is null or p_when not in ('ongoing', 'upcoming', 'recent')
    or p_limit is null or p_limit < 1 or p_limit > 50
    or p_offset is null or p_offset < 0 or p_offset > 1000000
    or p_include_registration is null
  then
    raise exception using errcode = '22023', message = 'invalid_directory_parameters';
  end if;

  with candidates as (
    select event.id, event.public_slug as code, event.name, event.venue,
      dates.start_date, dates.end_date
    from public.tournaments as event
    cross join lateral (
      select pg_catalog.min(day.day_date) as start_date,
        pg_catalog.max(day.day_date) as end_date
      from public.event_days as day where day.tournament_id = event.id
    ) as dates
    where event.listed_in_directory
      and dates.start_date is not null
      and (
        (p_when = 'ongoing' and dates.start_date <= today and dates.end_date >= today)
        or (p_when = 'upcoming' and dates.start_date > today)
        or (p_when = 'recent' and dates.end_date < today and dates.end_date >= today - 30)
      )
      and (
        query_text = ''
        or pg_catalog.strpos(pg_catalog.lower(event.name), pg_catalog.lower(query_text)) > 0
        or pg_catalog.strpos(pg_catalog.lower(coalesce(event.venue, '')), pg_catalog.lower(query_text)) > 0
      )
      and case
        when event.is_public then event.published_at is not null
        when p_include_registration and p_when = 'upcoming' and dates.start_date > today then (
          select state.registration_open
          from private.tournament_intro_state_v1(event.id, moment) as state
        )
        else false
      end
  ), probe as materialized (
    select candidates.*
    from candidates
    order by
      case when p_when = 'recent' then end_date end desc,
      case when p_when = 'recent' then start_date end desc,
      case when p_when <> 'recent' then start_date end asc,
      case when p_when <> 'recent' then end_date end asc,
      code asc
    limit p_limit + 1 offset p_offset
  ), page as materialized (
    select probe.*, pg_catalog.row_number() over (order by
      case when p_when = 'recent' then end_date end desc,
      case when p_when = 'recent' then start_date end desc,
      case when p_when <> 'recent' then start_date end asc,
      case when p_when <> 'recent' then end_date end asc,
      code asc
    ) as position
    from probe order by position limit p_limit
  )
  select pg_catalog.jsonb_build_object(
    'tournaments', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'code', page.code, 'name', page.name, 'venue', page.venue,
        'startDate', pg_catalog.to_char(page.start_date, 'YYYY-MM-DD'),
        'endDate', pg_catalog.to_char(page.end_date, 'YYYY-MM-DD'),
        'status', case p_when when 'recent' then 'finished' else p_when end,
        'dates', (select pg_catalog.jsonb_agg(pg_catalog.to_char(day.day_date, 'YYYY-MM-DD') order by day.day_date)
          from public.event_days as day where day.tournament_id = page.id),
        'introPath', case when state."public" then '/p/' || page.code || '/intro' end,
        'registrationOpen', state.registration_open,
        'schedulePublished', state.schedule_published
      ) order by page.position)
      from page
      cross join lateral private.tournament_intro_state_v1(page.id, moment) as state
    ), '[]'::jsonb),
    'nextOffset', case
      when (select pg_catalog.count(*) from probe) > p_limit and p_offset + p_limit <= 1000000
      then p_offset + p_limit
      else null
    end
  ) into result;

  return result;
end;
$$;

create or replace function public.get_public_tournament_join_v1(p_slug text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'code', event.public_slug, 'name', event.name,
    'introPath', case when state."public" then '/p/' || event.public_slug || '/intro' end,
    'registrationOpen', state.registration_open,
    'schedulePublished', state.schedule_published
  )
  from public.tournaments as event
  cross join lateral private.tournament_intro_state_v1(event.id, pg_catalog.statement_timestamp()) as state
  where p_slug ~ '^[a-z0-9-]{6,64}$'
    and event.public_slug = p_slug
    and (event.is_public or state.registration_open);
$$;

create or replace function public.get_public_tournament_intro_path_v1(p_tournament_id uuid, p_slug text)
returns text language sql stable security definer set search_path = '' as $$
  select '/p/' || event.public_slug || '/intro'
  from public.tournaments as event
  cross join lateral private.tournament_intro_state_v1(event.id, pg_catalog.statement_timestamp()) as state
  where p_slug ~ '^[a-z0-9-]{6,64}$'
    and event.id = p_tournament_id
    and event.public_slug = p_slug
    and event.is_public
    and state."public";
$$;

alter function public.list_tournament_directory_v2(text, text, integer, integer, boolean) owner to postgres;
alter function public.get_public_tournament_join_v1(text) owner to postgres;
alter function public.get_public_tournament_intro_path_v1(uuid, text) owner to postgres;

revoke all on function public.list_tournament_directory_v2(text, text, integer, integer, boolean),
  public.get_public_tournament_join_v1(text), public.get_public_tournament_intro_path_v1(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.list_tournament_directory_v2(text, text, integer, integer, boolean),
  public.get_public_tournament_join_v1(text), public.get_public_tournament_intro_path_v1(uuid, text)
  to anon, authenticated;

notify pgrst, 'reload schema';
