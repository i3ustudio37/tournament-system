-- #138 賽事列表（M12）。公開摘要契約 v1 的新增入口，只有 App 顯示列表。
--
-- ADD's false default backfills existing tournaments without changing their
-- publication state; the following true default applies only to new rows.
-- Replaying M12 never overwrites an owner's current listing choice.
-- authenticated gets only column-level UPDATE. The existing owner UPDATE
-- RLS policy and private.lock_owned_tournament advisory lock remain in force.
-- Listing can change after publication and never bumps schedule_revision;
-- M11's scheduling guard, its lock and all existing policies stay unchanged.
-- anon receives no SELECT on this column. tournaments_public_read continues
-- to allow code/QR access to published tournaments even when unlisted.
--
-- SECURITY DEFINER is necessary to read the non-public listing flag and
-- published_at without granting those columns to anon. Like get_public_rules_v1,
-- this is an intentionally anonymous public-summary exception: no login is
-- required. Its explicit is_public AND published_at AND listed_in_directory
-- predicate is the authorization boundary; bypassing RLS permits no broader
-- output. Only named public fields leave the database, never ids, owners,
-- contacts or the search term. No dynamic SQL or search-term logging.
--
-- Dates use event_days min/max and today's statement time in Asia/Taipei;
-- no dates means no listing. recent includes the previous 30 calendar days.
-- Pagination probes at most limit + 1 rows and never emits a next offset
-- outside 0..1000000. Search is a case-insensitive literal substring.
-- Rollback: docs/rollback/138-down-m12.sql (export listing choices first).

set lock_timeout = '5s';

alter table public.tournaments
  add column if not exists listed_in_directory boolean not null default false;
alter table public.tournaments alter column listed_in_directory set default true;

grant update (listed_in_directory) on public.tournaments to authenticated;

-- event_days already has UNIQUE (tournament_id, day_date) for min/max lookup.
create index if not exists tournaments_directory_idx
  on public.tournaments (id)
  where is_public = true and published_at is not null and listed_in_directory = true;

create or replace function public.list_tournament_directory_v1(
  p_q text default '',
  p_when text default 'ongoing',
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  query_text text := pg_catalog.btrim(p_q);
  today date := (pg_catalog.statement_timestamp() at time zone 'Asia/Taipei')::date;
  result jsonb;
begin
  if p_q is null or pg_catalog.char_length(query_text) > 100
    or p_q ~ '[[:cntrl:]]' or p_q ~ U&'[\007F-\009F]'
    or p_when is null or p_when not in ('ongoing', 'upcoming', 'recent')
    or p_limit is null or p_limit < 1 or p_limit > 50
    or p_offset is null or p_offset < 0 or p_offset > 1000000
  then
    -- Do not include submitted values in the error message or its detail.
    raise exception using errcode = '22023', message = 'invalid_directory_parameters';
  end if;

  with candidates as (
    select tournament.public_slug as code, tournament.name, tournament.venue,
      dates.start_date, dates.end_date
    from public.tournaments as tournament
    cross join lateral (
      select pg_catalog.min(day.day_date) as start_date,
        pg_catalog.max(day.day_date) as end_date
      from public.event_days as day
      where day.tournament_id = tournament.id
    ) as dates
    where tournament.is_public = true
      and tournament.published_at is not null
      and tournament.listed_in_directory = true
      and dates.start_date is not null
      and (
        (p_when = 'ongoing' and dates.start_date <= today and dates.end_date >= today)
        or (p_when = 'upcoming' and dates.start_date > today)
        or (p_when = 'recent' and dates.end_date < today and dates.end_date >= today - 30)
      )
      and (
        query_text = ''
        or pg_catalog.strpos(pg_catalog.lower(tournament.name), pg_catalog.lower(query_text)) > 0
        or pg_catalog.strpos(pg_catalog.lower(coalesce(tournament.venue, '')), pg_catalog.lower(query_text)) > 0
      )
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
  ), numbered as (
    select probe.*, pg_catalog.row_number() over (order by
      case when p_when = 'recent' then end_date end desc,
      case when p_when = 'recent' then start_date end desc,
      case when p_when <> 'recent' then start_date end asc,
      case when p_when <> 'recent' then end_date end asc,
      code asc
    ) as position
    from probe
  )
  select pg_catalog.jsonb_build_object(
    'tournaments', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'code', code,
      'name', name,
      'startDate', pg_catalog.to_char(start_date, 'YYYY-MM-DD'),
      'endDate', pg_catalog.to_char(end_date, 'YYYY-MM-DD'),
      'venue', venue,
      'status', case p_when when 'recent' then 'finished' else p_when end
    ) order by position) filter (where position <= p_limit), '[]'::jsonb),
    'nextOffset', case
      when pg_catalog.count(*) > p_limit and p_offset + p_limit <= 1000000
      then p_offset + p_limit
      else null
    end
  ) into result
  from numbered;

  return result;
end;
$$;

revoke all on function public.list_tournament_directory_v1(text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.list_tournament_directory_v1(text, text, integer, integer)
  to anon, authenticated;

reset lock_timeout;
