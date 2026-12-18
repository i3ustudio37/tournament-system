-- M8: competition rules (#14, docs/rules-14-plan.md §2, §5, §8).
--
-- * divisions: team cap, play format (+ custom text), target distance; still
--   editable after publication.
-- * tournament_rules: the rules document plus registration details, contacts,
--   fee and award rule. Owner-only (RLS + column grants); nothing for anon.
-- * set_rules_public_v1: the rules' own public switch (published_at). It never
--   touches tournaments.is_public.
-- * get_public_rules_v1: the ONLY way a non-owner reads rules. Whitelisted JSON,
--   hidden chapters and the data they would carry never leave the database.
--
-- Additive: code that predates M8 never reads the new table or columns, and
-- the publish guard only allows more columns. Safe to re-run (plan §9 step 3):
-- if not exists / create or replace / drop ... if exists everywhere.
--
-- Do not apply while a tournament is being played: ALTER TABLE takes a brief
-- ACCESS EXCLUSIVE lock; lock_timeout makes it fail fast instead of queueing.
set lock_timeout = '5s';

-- 1. Validators -------------------------------------------------------------
-- Pure, used by CHECK constraints. PostgreSQL checks EXECUTE on a function in
-- a CHECK as the writing role, so authenticated (owner writes through
-- PostgREST) needs EXECUTE; anon never writes these tables and gets nothing.
-- Same pattern as 20261007090000_roster_and_units.sql §3.

-- Rules body text: 0..p_max characters, newline allowed; every other control
-- character and the bidi overrides/isolates refused (src/lib/rules/model.ts).
create or replace function private.rules_text_valid_v1(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is not null
    and pg_catalog.length(p_text) <= p_max
    and p_text !~ '[\u0001-\u0009\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]'
$$;

-- Registration link: https only, <= 500, no whitespace (the JavaScript \s set),
-- control characters, bidi / zero-width / format characters (U+061C,
-- U+200B-U+200F, U+202A-U+202E, U+2060-U+2069, U+FEFF) or < > " ' ` \, and no
-- userinfo (an @ before the first / ? #). Mirrors isValidRegistrationUrl in
-- src/lib/rules/validate.ts; both are pinned by registration-url.cases.json.
create or replace function private.rules_url_valid_v1(p_url text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_url is not null
    and pg_catalog.length(p_url) <= 500
    and p_url ~ '^https://[^/?#@]+([/?#]|$)'
    and p_url !~ '[\u0001-\u001F\u007F \u00A0\u061C\u1680\u2000-\u200F\u2028\u2029\u202A-\u202F\u205F-\u2069\u3000\uFEFF<>"''`\\]'
$$;

-- Contacts: 0..3 objects, only name (required public text <= 40), phone and
-- email (each absent, null or a matching string).
create or replace function private.rules_contacts_valid_v1(p_contacts jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  contact jsonb;
  prop text;
begin
  if p_contacts is null
    or pg_catalog.jsonb_typeof(p_contacts) <> 'array'
    or pg_catalog.jsonb_array_length(p_contacts) > 3
    or pg_catalog.octet_length(p_contacts::text) > 4096
  then
    return false;
  end if;

  for contact in select value from pg_catalog.jsonb_array_elements(p_contacts) loop
    if pg_catalog.jsonb_typeof(contact) <> 'object' then
      return false;
    end if;

    for prop in select key from pg_catalog.jsonb_object_keys(contact) as keys(key) loop
      if prop not in ('name', 'phone', 'email') then
        return false;
      end if;
    end loop;

    if pg_catalog.jsonb_typeof(contact -> 'name') is distinct from 'string'
      or not private.public_text_valid_v1(contact ->> 'name', 40)
    then
      return false;
    end if;

    if contact ? 'phone' and pg_catalog.jsonb_typeof(contact -> 'phone') <> 'null' then
      if pg_catalog.jsonb_typeof(contact -> 'phone') <> 'string'
        or (contact ->> 'phone') !~ '^[0-9+()# -]{6,30}$'
      then
        return false;
      end if;
    end if;

    if contact ? 'email' and pg_catalog.jsonb_typeof(contact -> 'email') <> 'null' then
      if pg_catalog.jsonb_typeof(contact -> 'email') <> 'string'
        or pg_catalog.length(contact ->> 'email') > 120
        or (contact ->> 'email') !~ '^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
      then
        return false;
      end if;
    end if;
  end loop;

  return true;
end;
$$;

-- Award rule: 1..8 tiers {minTeams 1..512, places 1..16}, canonical integers,
-- only these two properties, minTeams strictly increasing, places never decreasing.
create or replace function private.rules_award_rule_valid_v1(p_rule jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  tier jsonb;
  prop text;
  min_teams numeric;
  places numeric;
  previous_min numeric := null;
  previous_places numeric := null;
begin
  -- 8 canonical tiers are ~270 bytes; the cap stops long decimals (1.000…0)
  -- from bloating the row.
  if p_rule is null
    or pg_catalog.jsonb_typeof(p_rule) <> 'array'
    or pg_catalog.jsonb_array_length(p_rule) not between 1 and 8
    or pg_catalog.octet_length(p_rule::text) > 1024
  then
    return false;
  end if;

  for tier in select value from pg_catalog.jsonb_array_elements(p_rule) loop
    if pg_catalog.jsonb_typeof(tier) <> 'object' then
      return false;
    end if;

    for prop in select key from pg_catalog.jsonb_object_keys(tier) as keys(key) loop
      if prop not in ('minTeams', 'places') then
        return false;
      end if;
    end loop;

    -- Canonical integers only: 1.0, 1.000000 or 1e0-style text is refused
    -- (jsonb keeps the scale of a decimal, so its text shows it).
    if pg_catalog.jsonb_typeof(tier -> 'minTeams') is distinct from 'number'
      or pg_catalog.jsonb_typeof(tier -> 'places') is distinct from 'number'
      or (tier -> 'minTeams')::text !~ '^[0-9]{1,3}$'
      or (tier -> 'places')::text !~ '^[0-9]{1,3}$'
    then
      return false;
    end if;

    min_teams := (tier -> 'minTeams')::numeric;
    places := (tier -> 'places')::numeric;

    if min_teams <> pg_catalog.trunc(min_teams) or min_teams not between 1 and 512
      or places <> pg_catalog.trunc(places) or places not between 1 and 16
      or (previous_min is not null and min_teams <= previous_min)
      or (previous_places is not null and places < previous_places)
    then
      return false;
    end if;

    previous_min := min_teams;
    previous_places := places;
  end loop;

  return true;
end;
$$;

-- The stored rules document (plan §2.3). Mirrors normalizeRulesDocument in
-- src/lib/rules/model.ts; both are pinned by src/lib/rules/sections.cases.json.
-- A new built-in key must be added here together with the new app code.
create or replace function private.rules_sections_valid_v1(p_sections jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  prop text;
  section jsonb;
  section_key text;
  seen text[] := '{}';
  builtin_keys constant text[] := array[
    'purpose', 'organizers', 'coHosts', 'dates', 'times', 'venue', 'eligibility',
    'registration', 'competition', 'regulations', 'penalties', 'appeals', 'awards',
    'supplementary'
  ];
begin
  if p_sections is null
    or pg_catalog.jsonb_typeof(p_sections) <> 'object'
    or pg_catalog.octet_length(p_sections::text) > 262144
  then
    return false;
  end if;

  for prop in select key from pg_catalog.jsonb_object_keys(p_sections) as keys(key) loop
    if prop not in ('version', 'sections') then
      return false;
    end if;
  end loop;

  if (p_sections -> 'version') is distinct from '1'::jsonb
    or pg_catalog.jsonb_typeof(p_sections -> 'sections') is distinct from 'array'
    or pg_catalog.jsonb_array_length(p_sections -> 'sections') > 30
  then
    return false;
  end if;

  for section in select value from pg_catalog.jsonb_array_elements(p_sections -> 'sections') loop
    if pg_catalog.jsonb_typeof(section) <> 'object' then
      return false;
    end if;

    for prop in select key from pg_catalog.jsonb_object_keys(section) as keys(key) loop
      if prop not in ('key', 'hidden', 'title', 'body') then
        return false;
      end if;
    end loop;

    if pg_catalog.jsonb_typeof(section -> 'key') is distinct from 'string' then
      return false;
    end if;

    section_key := section ->> 'key';

    if not (section_key = any (builtin_keys) or section_key ~ '^custom:[0-9a-f]{8}$')
      or section_key = any (seen)
    then
      return false;
    end if;

    seen := seen || section_key;

    -- Must be present and a jsonb boolean: "false" (string), null or absent are refused.
    if pg_catalog.jsonb_typeof(section -> 'hidden') is distinct from 'boolean' then
      return false;
    end if;

    if section ? 'title' then
      if pg_catalog.jsonb_typeof(section -> 'title') <> 'string'
        or not private.public_text_valid_v1(section ->> 'title', 40)
      then
        return false;
      end if;
    elsif not (section_key = any (builtin_keys)) then
      return false;
    end if;

    if pg_catalog.jsonb_typeof(section -> 'body') is distinct from 'string'
      or not private.rules_text_valid_v1(section ->> 'body', 5000)
    then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

revoke all on function private.rules_text_valid_v1(text, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.rules_url_valid_v1(text)
  from public, anon, authenticated, service_role;
revoke all on function private.rules_contacts_valid_v1(jsonb)
  from public, anon, authenticated, service_role;
revoke all on function private.rules_award_rule_valid_v1(jsonb)
  from public, anon, authenticated, service_role;
revoke all on function private.rules_sections_valid_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.rules_text_valid_v1(text, integer)
  to authenticated, service_role;
grant execute on function private.rules_url_valid_v1(text)
  to authenticated, service_role;
grant execute on function private.rules_contacts_valid_v1(jsonb)
  to authenticated, service_role;
grant execute on function private.rules_award_rule_valid_v1(jsonb)
  to authenticated, service_role;
grant execute on function private.rules_sections_valid_v1(jsonb)
  to authenticated, service_role;

-- Visible chapters of a stored document, in display order. Built-in chapters
-- absent from the document were never edited and count as visible: each goes
-- right after the nearest earlier built-in (the first one to the front), the
-- same rule as fillBuiltins in src/lib/rules/model.ts. Visible means exactly
-- "hidden" is the jsonb value false. Called only by the two SECURITY DEFINER
-- RPCs below, as their owner: no role is granted EXECUTE.
create or replace function private.rules_visible_sections_v1(p_sections jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  builtin_keys constant text[] := array[
    'purpose', 'organizers', 'coHosts', 'dates', 'times', 'venue', 'eligibility',
    'registration', 'competition', 'regulations', 'penalties', 'appeals', 'awards',
    'supplementary'
  ];
  items jsonb[];
  position_index integer;
  insert_at integer;
  result jsonb;
begin
  select coalesce(pg_catalog.array_agg(element.value order by element.ordinality), '{}'::jsonb[])
  into items
  from pg_catalog.jsonb_array_elements(
    case when pg_catalog.jsonb_typeof(p_sections -> 'sections') = 'array'
      then p_sections -> 'sections' else '[]'::jsonb end
  ) with ordinality as element(value, ordinality);

  for position_index in 1 .. pg_catalog.array_length(builtin_keys, 1) loop
    if not exists (
      select 1 from pg_catalog.unnest(items) as item(value)
      where item.value ->> 'key' = builtin_keys[position_index]
    ) then
      if position_index = 1 then
        insert_at := 0;
      else
        select item.ordinality::integer into insert_at
        from pg_catalog.unnest(items) with ordinality as item(value, ordinality)
        where item.value ->> 'key' = builtin_keys[position_index - 1];
      end if;

      items := items[1:insert_at]
        || pg_catalog.jsonb_build_object('key', builtin_keys[position_index], 'hidden', false, 'body', '')
        || items[insert_at + 1:];
    end if;
  end loop;

  select coalesce(pg_catalog.jsonb_agg(item.value order by item.ordinality), '[]'::jsonb)
  into result
  from pg_catalog.unnest(items) with ordinality as item(value, ordinality)
  where item.value -> 'hidden' = 'false'::jsonb;

  return result;
end;
$$;

revoke all on function private.rules_visible_sections_v1(jsonb)
  from public, anon, authenticated, service_role;

-- 2. Division details (plan §2.2) -----------------------------------------
alter table public.divisions
  add column if not exists team_cap integer
    constraint divisions_team_cap_check check (team_cap between 2 and 512),
  add column if not exists play_format text
    constraint divisions_play_format_check check (play_format in ('doubles', 'triples', 'custom')),
  add column if not exists play_format_custom text,
  add column if not exists target_distance_min smallint
    constraint divisions_target_distance_min_check check (target_distance_min between 1 and 20),
  add column if not exists target_distance_max smallint
    constraint divisions_target_distance_max_check check (target_distance_max between 1 and 20);

-- Written as CASE so a null play_format cannot make the expression NULL (and
-- so pass) while custom text is present. public_text_valid_v1(null, …) is false.
alter table public.divisions
  drop constraint if exists divisions_play_format_custom_valid;
alter table public.divisions
  add constraint divisions_play_format_custom_valid check (
    case when play_format is not distinct from 'custom'
      then private.public_text_valid_v1(play_format_custom, 20)
      else play_format_custom is null
    end
  );

alter table public.divisions
  drop constraint if exists divisions_target_distance_pair_check;
alter table public.divisions
  add constraint divisions_target_distance_pair_check check (
    (target_distance_min is null) = (target_distance_max is null)
    and (target_distance_min is null or target_distance_min <= target_distance_max)
  );

-- anon already has table-level SELECT on divisions (rows gated by
-- tournament_is_public), so the new columns are public once the tournament is
-- published (plan §5.5). New divisions never send them (no INSERT grant).
grant update (team_cap, play_format, play_format_custom, target_distance_min, target_distance_max)
  on public.divisions to authenticated;

-- 3. tournament_rules (plan §2.1) ------------------------------------------
create table if not exists public.tournament_rules (
  tournament_id         uuid primary key references public.tournaments (id) on delete cascade,
  sections              jsonb not null default '{"version":1,"sections":[]}'::jsonb
                          constraint tournament_rules_sections_valid
                          check (private.rules_sections_valid_v1(sections)),
  registration_deadline date null,
  registration_url      text null
                          constraint tournament_rules_url_valid
                          check (registration_url is null or private.rules_url_valid_v1(registration_url)),
  contacts              jsonb not null default '[]'::jsonb
                          constraint tournament_rules_contacts_valid
                          check (private.rules_contacts_valid_v1(contacts)),
  entry_fee             text null
                          constraint tournament_rules_fee_valid
                          check (entry_fee is null or private.public_text_valid_v1(entry_fee, 200)),
  award_rule            jsonb null
                          constraint tournament_rules_award_valid
                          check (award_rule is null or private.rules_award_rule_valid_v1(award_rule)),
  -- +1 only when content changes (save CAS); never for the public switch.
  revision              bigint not null default 0,
  -- The rules' own public switch; null = not public. Written only by set_rules_public_v1.
  published_at          timestamptz null,
  created_at            timestamptz not null default now(),
  -- Moves only when content changes; the public "last updated".
  content_updated_at    timestamptz not null default now()
);

alter table public.tournament_rules enable row level security;

-- Owner only, and only authenticated. No anon policy, no delete policy (rows
-- go with the tournament through the cascade). Non-owners, signed in or not,
-- read rules only through get_public_rules_v1.
drop policy if exists tournament_rules_owner_select on public.tournament_rules;
create policy tournament_rules_owner_select on public.tournament_rules
  for select to authenticated
  using (private.owns_tournament(tournament_id));

drop policy if exists tournament_rules_owner_insert on public.tournament_rules;
create policy tournament_rules_owner_insert on public.tournament_rules
  for insert to authenticated
  with check (private.owns_tournament(tournament_id));

drop policy if exists tournament_rules_owner_update on public.tournament_rules;
create policy tournament_rules_owner_update on public.tournament_rules
  for update to authenticated
  using (private.owns_tournament(tournament_id))
  with check (private.owns_tournament(tournament_id));

revoke all on table public.tournament_rules from public, anon, authenticated, service_role;
grant select on table public.tournament_rules to authenticated;
grant insert (tournament_id, sections, registration_deadline, registration_url, contacts, entry_fee, award_rule)
  on public.tournament_rules to authenticated;
grant update (sections, registration_deadline, registration_url, contacts, entry_fee, award_rule)
  on public.tournament_rules to authenticated;
grant select on table public.tournament_rules to service_role;

-- revision, published_at and the two timestamps belong to the database:
-- INSERT starts them over whatever was sent; UPDATE bumps revision and
-- content_updated_at only when content changed, so flipping the public switch
-- never makes a later save look stale.
create or replace function private.tournament_rules_touch()
returns trigger
language plpgsql
volatile
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.revision := 0;
    new.published_at := null;
    new.created_at := pg_catalog.now();
    new.content_updated_at := pg_catalog.now();
    return new;
  end if;

  if new.tournament_id is distinct from old.tournament_id then
    raise exception using errcode = '55000', message = 'tournament_rules_tournament_id_immutable';
  end if;

  new.created_at := old.created_at;

  if (new.sections, new.registration_deadline, new.registration_url,
      new.contacts, new.entry_fee, new.award_rule)
    is distinct from
     (old.sections, old.registration_deadline, old.registration_url,
      old.contacts, old.entry_fee, old.award_rule)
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

-- A trigger function is not called through EXECUTE by the writer: revoke only.
revoke all on function private.tournament_rules_touch()
  from public, anon, authenticated, service_role;

drop trigger if exists tournament_rules_touch on public.tournament_rules;
create trigger tournament_rules_touch
  before insert or update on public.tournament_rules
  for each row execute function private.tournament_rules_touch();

-- 4. Public switch (plan §5.2) ---------------------------------------------
create or replace function public.set_rules_public_v1(p_tournament_id uuid, p_public boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  tournament_venue text;
  tournament_units jsonb;
  rules_row public.tournament_rules%rowtype;
  section jsonb;
  has_content boolean := false;
  result_published_at timestamptz;
begin
  if p_tournament_id is null or p_public is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid');
  end if;

  -- Someone else's tournament and a missing one answer the same.
  select tournament.venue, tournament.units
  into tournament_venue, tournament_units
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and caller is not null
    and tournament.owner_id = caller;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  select * into rules_row
  from public.tournament_rules as rules
  where rules.tournament_id = p_tournament_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'no_rules');
  end if;

  if p_public then
    -- At least one visible chapter with its own text or system data to show.
    for section in
      select value from pg_catalog.jsonb_array_elements(private.rules_visible_sections_v1(rules_row.sections))
    loop
      has_content := (section ->> 'body') ~ '[^[:space:]\u3000]'
        or case section ->> 'key'
          when 'organizers' then tournament_units ?| array['supervisor', 'host', 'executor']
          when 'coHosts' then tournament_units ?| array['coHost', 'sponsor']
          when 'venue' then coalesce(pg_catalog.btrim(tournament_venue), '') <> ''
          when 'dates' then exists (
            select 1 from public.event_days as day where day.tournament_id = p_tournament_id)
          when 'times' then exists (
            select 1 from public.event_days as day where day.tournament_id = p_tournament_id)
          when 'eligibility' then exists (
            select 1 from public.divisions as division
            where division.tournament_id = p_tournament_id
              and (division.team_cap is not null or division.play_format is not null
                or division.target_distance_min is not null))
          when 'registration' then rules_row.registration_deadline is not null
            or rules_row.registration_url is not null
            or rules_row.entry_fee is not null
            or pg_catalog.jsonb_array_length(rules_row.contacts) > 0
          when 'competition' then exists (
            select 1 from public.stages as stage where stage.tournament_id = p_tournament_id)
          when 'awards' then rules_row.award_rule is not null
          else false
        end;
      exit when has_content;
    end loop;

    if not has_content then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'empty_rules');
    end if;
  end if;

  update public.tournament_rules as rules
  set published_at = case when p_public then coalesce(rules.published_at, pg_catalog.now()) else null end
  where rules.tournament_id = p_tournament_id
  returning rules.published_at into result_published_at;

  return pg_catalog.jsonb_build_object('ok', true, 'publishedAt', result_published_at);
end;
$$;

revoke all on function public.set_rules_public_v1(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_rules_public_v1(uuid, boolean)
  to authenticated;

-- 5. Public read (plan §5.3, §5.4) -----------------------------------------
-- Null for a malformed slug, an unknown one, and rules that are not public:
-- the caller cannot tell them apart. Does NOT look at is_public. Every object
-- is built from named fields; nothing reads teams, matches, entries, draws,
-- tie resolutions, cancellations or courts; no id, owner or revision leaves.
create or replace function public.get_public_rules_v1(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_tournament_id uuid;
  tournament_slug text;
  tournament_name text;
  tournament_venue text;
  tournament_units jsonb;
  tournament_public boolean;
  rules_row public.tournament_rules%rowtype;
  visible jsonb;
  visible_keys text[];
  show_venue boolean;
  show_days boolean;
  show_eligibility boolean;
  show_competition boolean;
  unit_keys text[] := '{}';
  units_out jsonb;
  registration_out jsonb := null;
  award_out jsonb := null;
  event_days_out jsonb := null;
  divisions_out jsonb := null;
  sections_out jsonb;
begin
  if p_slug is null or pg_catalog.length(p_slug) > 64 or p_slug !~ '^[a-z0-9-]{6,64}$' then
    return null;
  end if;

  select tournament.id, tournament.public_slug, tournament.name, tournament.venue,
         tournament.units, tournament.is_public
  into target_tournament_id, tournament_slug, tournament_name, tournament_venue,
       tournament_units, tournament_public
  from public.tournaments as tournament
  join public.tournament_rules as rules on rules.tournament_id = tournament.id
  where tournament.public_slug = p_slug
    and rules.published_at is not null;

  if not found then
    return null;
  end if;

  select * into rules_row
  from public.tournament_rules as rules
  where rules.tournament_id = target_tournament_id;

  visible := private.rules_visible_sections_v1(rules_row.sections);

  select coalesce(pg_catalog.array_agg(section.value ->> 'key'), '{}')
  into visible_keys
  from pg_catalog.jsonb_array_elements(visible) as section(value);

  show_venue := 'venue' = any (visible_keys);
  show_days := 'dates' = any (visible_keys) or 'times' = any (visible_keys);
  show_eligibility := 'eligibility' = any (visible_keys);
  show_competition := 'competition' = any (visible_keys);

  if 'organizers' = any (visible_keys) then
    unit_keys := unit_keys || array['supervisor', 'host', 'executor'];
  end if;
  if 'coHosts' = any (visible_keys) then
    unit_keys := unit_keys || array['coHost', 'sponsor'];
  end if;

  -- units are validated (tournament_units_valid_v1): arrays of strings only.
  select coalesce(pg_catalog.jsonb_object_agg(unit.key, unit.value), '{}'::jsonb)
  into units_out
  from pg_catalog.jsonb_each(tournament_units) as unit(key, value)
  where unit.key = any (unit_keys);

  if 'registration' = any (visible_keys) then
    registration_out := pg_catalog.jsonb_build_object(
      'deadline', pg_catalog.to_char(rules_row.registration_deadline, 'YYYY-MM-DD'),
      'url', rules_row.registration_url,
      'contacts', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'name', contact.value ->> 'name',
          'phone', case when pg_catalog.jsonb_typeof(contact.value -> 'phone') = 'string'
            then contact.value ->> 'phone' end,
          'email', case when pg_catalog.jsonb_typeof(contact.value -> 'email') = 'string'
            then contact.value ->> 'email' end
        ) order by contact.ordinality), '[]'::jsonb)
        from pg_catalog.jsonb_array_elements(rules_row.contacts) with ordinality as contact(value, ordinality)
      ),
      'entryFee', rules_row.entry_fee
    );
  end if;

  if 'awards' = any (visible_keys) and rules_row.award_rule is not null then
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'minTeams', (tier.value -> 'minTeams')::numeric::integer,
      'places', (tier.value -> 'places')::numeric::integer
    ) order by tier.ordinality)
    into award_out
    from pg_catalog.jsonb_array_elements(rules_row.award_rule) with ordinality as tier(value, ordinality);
  end if;

  if show_days then
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'date', pg_catalog.to_char(day.day_date, 'YYYY-MM-DD'),
      'startMinute', day.start_minute,
      'endMinute', day.end_minute
    ) order by day.day_date), '[]'::jsonb)
    into event_days_out
    from public.event_days as day
    where day.tournament_id = target_tournament_id;
  end if;

  if show_days or show_eligibility or show_competition then
    select coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('order', division.division_order, 'name', division.name)
      || case when show_eligibility then pg_catalog.jsonb_build_object(
           'teamCap', division.team_cap,
           'playFormat', division.play_format,
           'playFormatCustom', division.play_format_custom,
           'targetDistanceMin', division.target_distance_min,
           'targetDistanceMax', division.target_distance_max
         ) else '{}'::jsonb end
      || case when show_days then pg_catalog.jsonb_build_object('days', (
           select coalesce(pg_catalog.jsonb_agg(division_day.value order by division_day.day_date), '[]'::jsonb)
           from (
             select day.day_date,
                    pg_catalog.jsonb_build_object(
                      'date', pg_catalog.to_char(day.day_date, 'YYYY-MM-DD'),
                      'windows', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        -- null = the venue's time that day (divisionDayWindows in TS)
                        'start', coalesce(window_row.start_minute, day.start_minute),
                        'end', coalesce(window_row.end_minute, day.end_minute)
                      ) order by window_row.window_no)
                    ) as value
             from public.division_days as window_row
             join public.event_days as day
               on day.id = window_row.event_day_id
              and day.tournament_id = window_row.tournament_id
             where window_row.tournament_id = target_tournament_id
               and window_row.division_id = division.id
             group by day.id, day.day_date
           ) as division_day
         )) else '{}'::jsonb end
      || case when show_competition then pg_catalog.jsonb_build_object('stages', (
           select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'stageOrder', stage.stage_order,
             'name', stage.name,
             -- Whitelisted keys with scalar values only; time whitelisted per key.
             'config', (
               select coalesce(pg_catalog.jsonb_object_agg(entry.key,
                 case when entry.key = 'time' then (
                   select coalesce(pg_catalog.jsonb_object_agg(time_entry.key, time_entry.value), '{}'::jsonb)
                   from pg_catalog.jsonb_each(entry.value) as time_entry(key, value)
                   where time_entry.key in ('mode', 'minutes', 'endsLimit', 'minutesPerEnd', 'bufferMinutes')
                     and pg_catalog.jsonb_typeof(time_entry.value) in ('string', 'number')
                 ) else entry.value end
               ), '{}'::jsonb)
               from pg_catalog.jsonb_each(
                 case when pg_catalog.jsonb_typeof(stage.config) = 'object' then stage.config else '{}'::jsonb end
               ) as entry(key, value)
               where (entry.key = 'time' and pg_catalog.jsonb_typeof(entry.value) = 'object')
                  or (entry.key in ('format', 'pointsToWin', 'groupCount', 'roundCount', 'advanceCount', 'grandFinal')
                      and pg_catalog.jsonb_typeof(entry.value) in ('string', 'number', 'null'))
             )
           ) order by stage.stage_order), '[]'::jsonb)
           from public.stages as stage
           where stage.tournament_id = target_tournament_id
             and stage.division_id = division.id
         )) else '{}'::jsonb end
      order by division.division_order), '[]'::jsonb)
    into divisions_out
    from public.divisions as division
    where division.tournament_id = target_tournament_id;
  end if;

  -- title null = the built-in default title (the app fills it in).
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'key', section.value ->> 'key',
    'title', section.value -> 'title',
    'body', section.value ->> 'body'
  ) order by section.ordinality), '[]'::jsonb)
  into sections_out
  from pg_catalog.jsonb_array_elements(visible) with ordinality as section(value, ordinality);

  return pg_catalog.jsonb_build_object(
    'tournament', pg_catalog.jsonb_build_object(
      'code', tournament_slug,
      'name', tournament_name,
      'venue', case when show_venue then tournament_venue end,
      'units', units_out
    ),
    'registration', registration_out,
    'awardRule', award_out,
    'eventDays', event_days_out,
    'divisions', divisions_out,
    'rules', pg_catalog.jsonb_build_object(
      'sections', sections_out,
      'updatedAt', rules_row.content_updated_at
    ),
    'published', tournament_public
  );
end;
$$;

revoke all on function public.get_public_rules_v1(text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_public_rules_v1(text)
  to anon, authenticated;

-- 6. Publish whitelist (plan §8) -------------------------------------------
-- The five division detail columns stay editable after publication, like the
-- division name. Copied verbatim from 20261007090000_roster_and_units.sql
-- (the latest definition); only the divisions branch changes. CREATE OR
-- REPLACE keeps the owner and ACL. tournament_rules is not guarded.
create or replace function private.guard_published_tournament_settings()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  published boolean;
  lock_tournament_id uuid;
begin
  if tg_op = 'INSERT' then
    -- Serialize configuration writes with publish/cancel RPCs. The decision
    -- below still depends only on persisted tournament state, never the caller.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(new.tournament_id::text, 684033561924879125::bigint)
    );

    select tournament.published_at is not null
    into published
    from public.tournaments as tournament
    where tournament.id = new.tournament_id;

    if coalesce(published, false) then
      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(old.tournament_id::text, 684033561924879125::bigint)
    );

    select tournament.published_at is not null
    into published
    from public.tournaments as tournament
    where tournament.id = old.tournament_id;

    if coalesce(published, false) then
      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    -- A row can only move between tournaments through privileged SQL, but keep
    -- the lock order stable even for that path to avoid cross-tournament
    -- deadlocks. This is the same advisory key used by lock_owned_tournament.
    for lock_tournament_id in
      select distinct target.tournament_id
      from pg_catalog.unnest(array[old.tournament_id, new.tournament_id]) as target(tournament_id)
      where target.tournament_id is not null
      order by target.tournament_id
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(lock_tournament_id::text, 684033561924879125::bigint)
      );
    end loop;

    select coalesce(pg_catalog.bool_or(tournament.published_at is not null), false)
    into published
    from public.tournaments as tournament
    where tournament.id in (old.tournament_id, new.tournament_id);

    if published then
      if tg_table_name = 'courts'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then
        return new;
      elsif tg_table_name = 'divisions'
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ]) then
        return new;
      elsif tg_table_name = 'teams'
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ]) then
        return new;
      elsif tg_table_name = 'stages'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then
        return new;
      end if;

      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return new;
  end if;

  raise exception using errcode = '55000', message = 'tournament_published';
end;
$$;

reset lock_timeout;
