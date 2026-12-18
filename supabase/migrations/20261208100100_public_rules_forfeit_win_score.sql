-- Project the optional forfeit win score in the public rules.
-- Rollback: docs/rollback/public-rules-forfeit-win-score-down.sql.
-- Apply through the transactional migration runner, or use psql -X -v ON_ERROR_STOP=1 -1.
-- Release checklist:
-- 1. The owner verifies the existing body hash (0faf7eab21d390ce8ebe3a3cbcfa608a)
--    and function attributes on production before applying, using a read-only query:
--    select pg_catalog.md5(prosrc), prosecdef, proconfig, provolatile, proacl, proowner
--    from pg_catalog.pg_proc
--    where oid = pg_catalog.to_regprocedure('public.get_public_rules_v1(text)');
--    Expect SECURITY DEFINER, empty search_path, STABLE, EXECUTE for anon and
--    authenticated, and the existing function owner with its owner privilege.
-- 2. The owner applies this migration and verifies the new body hash
--    (f0bce4cefdab4a71bf1c7ef865c7c6df) and matching attributes before the web release.
set lock_timeout = '5s';

do $public_rules_forfeit_score_precheck$
begin
  if (
    select pg_catalog.md5(procedure.prosrc)
    from pg_catalog.pg_proc as procedure
    where procedure.oid = pg_catalog.to_regprocedure('public.get_public_rules_v1(text)')
  ) is distinct from '0faf7eab21d390ce8ebe3a3cbcfa608a' then
    raise exception using errcode = '55000', message = 'public_rules_forfeit_score_precheck_failed',
      detail = 'public.get_public_rules_v1(text) does not match the expected function body.';
  end if;
end;
$public_rules_forfeit_score_precheck$;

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
                  or (entry.key = 'forfeitWinScore' and pg_catalog.jsonb_typeof(entry.value) = 'number')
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
