create or replace function public.publish_tournament(
  p_tournament_id uuid,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  marker text;
  current_revision bigint;
  next_revision bigint;
  published_at_value timestamptz;
begin
  -- Do not let a non-owner use another tournament UUID to queue behind its
  -- advisory lock. lock_owned_tournament repeats this check after acquiring it.
  if (select auth.uid()) is null or not exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  marker := pg_catalog.current_setting(
    'private.schedule_revision_markers', true
  );
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if current_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  if exists (
    select 1
    from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and (tournament.published_at is not null or tournament.is_public)
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'already_published'
    );
  end if;

  if not exists (
    select 1
    from public.matches as match_row
    where match_row.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'no_schedule'
    );
  end if;

  -- Match the stored-row rule in classifyMatch: round-robin rows are never
  -- byes; an unplayed non-round-robin row is a walkover only when exactly one
  -- team is present and neither court nor time is assigned. Null/null
  -- placeholders are exempt only in elimination namespaces and only with no
  -- placement or match number, pending status, and no score. Half-placed rows
  -- remain unplaced matches.
  if exists (
    select 1
    from public.matches as match_row
    where match_row.tournament_id = p_tournament_id
      and not (
        match_row.match_key !~ '^rr:'
        and (
          (match_row.team_a_id is null and match_row.team_b_id is not null)
          or (match_row.team_a_id is not null and match_row.team_b_id is null)
        )
        and match_row.court_no is null
        and match_row.scheduled_at is null
        or (
          (
            match_row.match_key ~ '^se:'
            or match_row.match_key ~ '^de:'
            or match_row.match_key ~ '^gde:g[1-9][0-9]*:'
            or match_row.match_key ~ '^pl:'
          )
          and (
            match_row.team_a_id is null
            or match_row.team_b_id is null
          )
          and match_row.court_no is null
          and match_row.scheduled_at is null
          and match_row.match_no is null
          and match_row.status = 'pending'
          and match_row.score_a is null
          and match_row.score_b is null
        )
      )
      and (match_row.court_no is null or match_row.scheduled_at is null)
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'unplaced_matches'
    );
  end if;

  if exists (
    select 1
    from public.matches as match_row
    where match_row.tournament_id = p_tournament_id
      and match_row.court_no is not null
      and match_row.scheduled_at is not null
    group by match_row.court_no, match_row.scheduled_at
    having pg_catalog.count(*) > 1
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'court_time_clash'
    );
  end if;

  update public.tournaments as tournament
  set published_at = pg_catalog.now(),
      is_public = true
  where tournament.id = p_tournament_id
  returning tournament.published_at into published_at_value;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'publishedAt', published_at_value
  );
end;
$$;
