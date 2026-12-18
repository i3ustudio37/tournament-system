-- L1 (#573). Run the release preflight for out-of-range registration_deadline values first.
set local lock_timeout = '5s';

create table public.tournament_intros (
  tournament_id uuid primary key references public.tournaments(id) on delete cascade,
  enabled boolean not null default false,
  hide_at timestamptz,
  revision integer not null default 0 check (revision >= 0),
  updated_at timestamptz not null default pg_catalog.statement_timestamp()
);

alter table public.tournament_intros enable row level security;
revoke all on table public.tournament_intros from public, anon, authenticated, service_role;
grant select on table public.tournament_intros to authenticated;
create policy tournament_intros_owner_select on public.tournament_intros
  for select to authenticated using (private.owns_tournament(tournament_id));

alter table public.tournament_rules
  add column registration_opens_at timestamptz,
  add column registration_opens_immediately boolean not null default false,
  add column registration_closes_at timestamptz;

update public.tournament_rules
set registration_closes_at = (registration_deadline + time '23:59') at time zone 'Asia/Taipei'
where registration_deadline is not null;

alter table public.tournament_rules
  add constraint tournament_rules_registration_opens_exclusive
    check (registration_opens_at is null or not registration_opens_immediately) not valid,
  add constraint tournament_rules_registration_chronology
    check (registration_opens_at <= registration_closes_at) not valid,
  add constraint tournament_rules_registration_opens_sane check (
    pg_catalog.isfinite(registration_opens_at)
    and pg_catalog.date_trunc('minute', registration_opens_at at time zone 'Asia/Taipei')
      = registration_opens_at at time zone 'Asia/Taipei'
    and (registration_opens_at at time zone 'Asia/Taipei')::date between date '2000-01-01' and date '2100-12-31'
  ) not valid,
  add constraint tournament_rules_registration_closes_sane check (
    pg_catalog.isfinite(registration_closes_at)
    and pg_catalog.date_trunc('minute', registration_closes_at at time zone 'Asia/Taipei')
      = registration_closes_at at time zone 'Asia/Taipei'
    and (registration_closes_at at time zone 'Asia/Taipei')::date between date '2000-01-01' and date '2100-12-31'
  ) not valid;

alter table public.tournament_rules
  validate constraint tournament_rules_registration_opens_exclusive,
  validate constraint tournament_rules_registration_chronology,
  validate constraint tournament_rules_registration_opens_sane,
  validate constraint tournament_rules_registration_closes_sane;

grant insert (registration_opens_at, registration_opens_immediately, registration_closes_at),
      update (registration_opens_at, registration_opens_immediately, registration_closes_at)
on public.tournament_rules to authenticated;

-- Previous prosrc MD5: da345d85c2706981ec7414afaa879a69.
create or replace function private.tournament_rules_touch()
returns trigger
language plpgsql
volatile
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.registration_closes_at is not null then
      new.registration_deadline := (new.registration_closes_at at time zone 'Asia/Taipei')::date;
    elsif new.registration_deadline is not null then
      new.registration_closes_at := (new.registration_deadline + time '23:59') at time zone 'Asia/Taipei';
    end if;

    new.revision := 0;
    new.published_at := null;
    new.created_at := pg_catalog.now();
    new.content_updated_at := pg_catalog.now();
    return new;
  end if;

  if new.tournament_id is distinct from old.tournament_id then
    raise exception using errcode = '55000', message = 'tournament_rules_tournament_id_immutable';
  end if;

  if new.registration_closes_at is distinct from old.registration_closes_at then
    new.registration_deadline := (new.registration_closes_at at time zone 'Asia/Taipei')::date;
  elsif new.registration_deadline is distinct from old.registration_deadline then
    new.registration_closes_at := (new.registration_deadline + time '23:59') at time zone 'Asia/Taipei';
  end if;

  new.created_at := old.created_at;

  if (new.sections, new.registration_deadline, new.registration_url,
      new.contacts, new.entry_fee, new.award_rule,
      new.registration_opens_at, new.registration_opens_immediately, new.registration_closes_at)
    is distinct from
     (old.sections, old.registration_deadline, old.registration_url,
      old.contacts, old.entry_fee, old.award_rule,
      old.registration_opens_at, old.registration_opens_immediately, old.registration_closes_at)
  then
    new.revision := old.revision + 1;
    new.content_updated_at := pg_catalog.now();
  else
    new.revision := old.revision;
    new.content_updated_at := old.content_updated_at;
  end if;

  return new;
end;
$$;

create function private.tournament_intro_hide_at_v1(p_tournament_id uuid)
returns timestamptz language sql stable security invoker set search_path = '' as $$
  select (pg_catalog.max(day.day_date) + 8)::timestamp at time zone 'Asia/Taipei'
  from public.event_days as day where day.tournament_id = p_tournament_id;
$$;

create function private.tournament_intro_event_days_touch()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
  target_ids uuid[] := case tg_op
    when 'INSERT' then array[new.tournament_id]
    when 'DELETE' then array[old.tournament_id]
    else array[old.tournament_id, new.tournament_id]
  end;
begin
  -- The existing BEFORE guard already serialized event-day mutations.
  update public.tournament_intros as intro
  set hide_at = private.tournament_intro_hide_at_v1(intro.tournament_id),
      updated_at = pg_catalog.statement_timestamp()
  where intro.tournament_id = any(target_ids)
    and intro.enabled and intro.hide_at > pg_catalog.statement_timestamp()
    and exists (select 1 from public.tournaments as event where event.id = intro.tournament_id);
  return null;
end;
$$;

create trigger tournament_intro_event_days_touch
  after insert or update of day_date, tournament_id or delete on public.event_days
  for each row execute function private.tournament_intro_event_days_touch();

create function private.tournament_intro_state_v1(p_tournament_id uuid, p_now timestamptz)
returns table ("public" boolean, phase text, registration_open boolean,
               schedule_published boolean, rules_public boolean, indexable boolean)
language sql stable security invoker set search_path = '' as $$
  select active, registration_phase, active and registration_phase = 'open',
         is_public, rules_public, active and listed_in_directory
  from (
    select coalesce(intro.enabled and p_now < intro.hide_at, false) as active,
           case
             when rules.registration_closes_at is null
               or (rules.registration_opens_at is null and not coalesce(rules.registration_opens_immediately, false)) then 'none'
             when p_now < rules.registration_opens_at then 'upcoming'
             when p_now < rules.registration_closes_at + interval '1 minute' then 'open'
             else 'closed'
           end as registration_phase,
           event.is_public, rules.published_at is not null as rules_public, event.listed_in_directory
    from public.tournaments as event
    left join public.tournament_intros as intro on intro.tournament_id = event.id
    left join public.tournament_rules as rules on rules.tournament_id = event.id
    where event.id = p_tournament_id
  ) as status;
$$;

create function private.tournament_intro_payload_v1(p_tournament_id uuid, p_now timestamptz)
returns table (payload jsonb, registration_hidden boolean)
language sql stable security invoker set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'code', event.public_slug, 'name', event.name, 'venue', event.venue,
    'dates', coalesce((select pg_catalog.jsonb_agg(day.day_date order by day.day_date)
      from public.event_days as day where day.tournament_id = event.id), '[]'::jsonb),
    'divisionNames', coalesce((select pg_catalog.jsonb_agg(division.name order by division.division_order, division.id)
      from public.divisions as division where division.tournament_id = event.id), '[]'::jsonb),
    'units', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'supervisor', event.units -> 'supervisor', 'host', event.units -> 'host',
      'executor', event.units -> 'executor', 'coHost', event.units -> 'coHost', 'sponsor', event.units -> 'sponsor')),
    'registration', pg_catalog.jsonb_build_object(
      'opensAt', rules.registration_opens_at, 'opensImmediately', rules.registration_opens_immediately,
      'closesAt', rules.registration_closes_at, 'url', rules.registration_url, 'entryFee', rules.entry_fee,
      'contacts', case when visibility.hidden then '[]'::jsonb else coalesce((
        select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'name', item.contact ->> 'name', 'phone', item.contact ->> 'phone', 'email', item.contact ->> 'email')
          order by item.position)
        from pg_catalog.jsonb_array_elements(rules.contacts) with ordinality as item(contact, position)
        where pg_catalog.jsonb_typeof(item.contact -> 'name') = 'string'
      ), '[]'::jsonb) end,
      'phase', state.phase, 'open', state.registration_open),
    'rulesPublic', state.rules_public, 'schedulePublished', state.schedule_published,
    'hideAt', intro.hide_at, 'indexable', state.indexable
  ), visibility.hidden
  from public.tournaments as event
  left join public.tournament_intros as intro on intro.tournament_id = event.id
  left join public.tournament_rules as rules on rules.tournament_id = event.id
  cross join lateral private.tournament_intro_state_v1(event.id, p_now) as state
  cross join lateral (
    select not exists (
      select 1 from pg_catalog.jsonb_array_elements(private.rules_visible_sections_v1(rules.sections)) as visible(section)
      where visible.section ->> 'key' = 'registration'
    ) as hidden
  ) as visibility
  where event.id = p_tournament_id;
$$;

create function public.set_tournament_intro_public_v1(
  p_tournament_id uuid, p_expected_revision integer, p_enabled boolean
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  current_revision integer;
  next_hide_at timestamptz;
begin
  if p_tournament_id is null or p_expected_revision is null or p_expected_revision < 0 or p_enabled is null then
    return '{"ok":false,"code":"invalid_payload"}'::jsonb;
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return '{"ok":false,"code":"not_owner"}'::jsonb;
  end if;

  select revision into current_revision from public.tournament_intros where tournament_id = p_tournament_id;
  if coalesce(current_revision, 0) <> p_expected_revision then
    return '{"ok":false,"code":"stale"}'::jsonb;
  end if;
  if p_enabled then
    next_hide_at := private.tournament_intro_hide_at_v1(p_tournament_id);
    if next_hide_at is null then return '{"ok":false,"code":"no_event_days"}'::jsonb; end if;
    if next_hide_at <= pg_catalog.statement_timestamp() then
      return '{"ok":false,"code":"hide_at_passed"}'::jsonb;
    end if;
  end if;

  insert into public.tournament_intros (tournament_id, enabled, hide_at, revision)
  values (p_tournament_id, p_enabled, next_hide_at, p_expected_revision + 1)
  on conflict (tournament_id) do update set enabled = excluded.enabled, hide_at = excluded.hide_at,
    revision = excluded.revision, updated_at = excluded.updated_at;
  return pg_catalog.jsonb_build_object('ok', true, 'revision', p_expected_revision + 1,
                                       'enabled', p_enabled, 'hideAt', next_hide_at);
end;
$$;

create function public.get_public_tournament_intro_v1(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  event_id uuid;
  moment constant timestamptz := pg_catalog.statement_timestamp();
  state record;
begin
  if p_slug is null or pg_catalog.length(p_slug) > 64 or p_slug !~ '^[a-z0-9-]{6,64}$' then return null; end if;
  select id into event_id from public.tournaments where public_slug = p_slug;
  if not found then return null; end if;
  select * into state from private.tournament_intro_state_v1(event_id, moment);
  if state."public" then
    return (select payload from private.tournament_intro_payload_v1(event_id, moment));
  end if;
  if state.schedule_published then
    return pg_catalog.jsonb_build_object('redirect', true, 'code', p_slug);
  end if;
  return null;
end;
$$;

create function public.get_tournament_intro_preview_v1(p_tournament_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  moment constant timestamptz := pg_catalog.statement_timestamp();
begin
  if not exists (select 1 from public.tournaments as event
                 where event.id = p_tournament_id and event.owner_id = (select auth.uid())) then
    return null;
  end if;
  return (
    select pg_catalog.jsonb_build_object(
      'intro', content.payload, 'registrationHidden', content.registration_hidden,
      'public', state."public", 'enabled', coalesce(intro.enabled, false),
      'revision', coalesce(intro.revision, 0), 'listedInDirectory', event.listed_in_directory
    )
    from public.tournaments as event
    left join public.tournament_intros as intro on intro.tournament_id = event.id
    cross join lateral private.tournament_intro_state_v1(event.id, moment) as state
    cross join lateral private.tournament_intro_payload_v1(event.id, moment) as content
    where event.id = p_tournament_id
  );
end;
$$;

create function public.list_public_intro_codes_v1()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('code', code, 'updatedAt', updated_at)
                                       order by code), '[]'::jsonb)
  from (
    select event.public_slug as code, greatest(intro.updated_at, rules.content_updated_at) as updated_at
    from public.tournament_intros as intro
    join public.tournaments as event on event.id = intro.tournament_id
    left join public.tournament_rules as rules on rules.tournament_id = event.id
    cross join lateral private.tournament_intro_state_v1(event.id, pg_catalog.statement_timestamp()) as state
    where state.indexable
    order by event.public_slug
    limit 50000
  ) as indexable;
$$;

revoke all on function private.tournament_intro_hide_at_v1(uuid), private.tournament_intro_event_days_touch(),
  private.tournament_intro_state_v1(uuid, timestamptz), private.tournament_intro_payload_v1(uuid, timestamptz),
  public.set_tournament_intro_public_v1(uuid, integer, boolean), public.get_tournament_intro_preview_v1(uuid),
  public.get_public_tournament_intro_v1(text), public.list_public_intro_codes_v1()
from public, anon, authenticated, service_role;
grant execute on function public.set_tournament_intro_public_v1(uuid, integer, boolean),
  public.get_tournament_intro_preview_v1(uuid) to authenticated;
grant execute on function public.get_public_tournament_intro_v1(text) to anon, authenticated;
grant execute on function public.list_public_intro_codes_v1() to anon;

notify pgrst, 'reload schema';
