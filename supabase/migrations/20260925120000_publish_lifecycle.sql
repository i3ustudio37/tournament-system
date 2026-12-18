-- Publish and cancel tournaments as one revisioned lifecycle operation.

alter table public.tournaments
  add column published_at timestamptz null;

-- Legacy public tournaments are already published; private tournaments with
-- historical scores deliberately remain unpublished.
update public.tournaments
set published_at = pg_catalog.now()
where is_public = true;

-- 0001 granted broad writes, 0002 tightened table grants, and the atomic
-- schedule/cleanup migrations left authenticated column grants for is_public
-- and public_slug. Revoke both table and column grants before granting the
-- exact create/rename surface required by the current actions.
revoke insert, update on public.tournaments from authenticated;
revoke insert (owner_id, name, venue, public_slug, is_public),
       update (name, venue, public_slug, is_public)
  on public.tournaments from authenticated;

grant insert (owner_id, name, venue, public_slug)
  on public.tournaments to authenticated;
grant update (name, venue)
  on public.tournaments to authenticated;

create function private.force_tournament_unpublished_on_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  new.is_public := false;
  new.published_at := null;
  return new;
end;
$$;

revoke execute on function private.force_tournament_unpublished_on_insert()
  from public, anon, authenticated, service_role;

create trigger tournaments_force_unpublished_on_insert
before insert on public.tournaments
for each row
execute function private.force_tournament_unpublished_on_insert();

create function private.prevent_published_tournament_delete()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if old.published_at is not null or old.is_public then
    raise exception using
      errcode = '55000',
      message = 'tournament_published';
  end if;

  return old;
end;
$$;

revoke execute on function private.prevent_published_tournament_delete()
  from public, anon, authenticated, service_role;

create trigger tournaments_prevent_published_delete
before delete on public.tournaments
for each row
execute function private.prevent_published_tournament_delete();

create table public.tournament_cancellations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  tournament_id uuid not null
    references public.tournaments (id) on delete cascade,
  canceled_at timestamptz not null default pg_catalog.now(),
  actor uuid not null,
  cleared_match_count integer not null check (cleared_match_count >= 0),
  scored_match_count integer not null check (scored_match_count >= 0),
  matches_snapshot jsonb not null
    check (pg_catalog.jsonb_typeof(matches_snapshot) = 'array'),
  entries_snapshot jsonb not null
    check (pg_catalog.jsonb_typeof(entries_snapshot) = 'array')
);

alter table public.tournament_cancellations enable row level security;

create policy tournament_cancellations_owner_select
on public.tournament_cancellations
for select to authenticated
using (private.owns_tournament(tournament_id));

revoke all on public.tournament_cancellations
  from public, anon, authenticated, service_role;
grant select on public.tournament_cancellations to authenticated;

create function public.publish_tournament(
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
  -- team is present and neither court nor time is assigned. A null/null
  -- placeholder and every half-placed row remain unplaced matches.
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

revoke execute on function public.publish_tournament(uuid, bigint)
  from public, anon, service_role;
grant execute on function public.publish_tournament(uuid, bigint)
  to authenticated;

create function public.cancel_tournament(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_confirm_name text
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
  current_name text;
  current_is_public boolean;
  current_published_at timestamptz;
  matches_snapshot jsonb;
  entries_snapshot jsonb;
  cleared_match_count integer;
  scored_match_count integer;
begin
  -- Keep the same owner-before-lock ordering as publish_tournament.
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

  select tournament.name, tournament.is_public, tournament.published_at
  into current_name, current_is_public, current_published_at
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if not current_is_public or current_published_at is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_published'
    );
  end if;

  if p_confirm_name is distinct from current_name then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'confirm_mismatch'
    );
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id),
    '[]'::jsonb
  )
  into matches_snapshot
  from public.matches as match_row
  where match_row.tournament_id = p_tournament_id;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry_row)
      order by entry_row.stage_id, entry_row.team_id),
    '[]'::jsonb
  )
  into entries_snapshot
  from public.stage_entries as entry_row
  where entry_row.tournament_id = p_tournament_id;

  cleared_match_count := pg_catalog.jsonb_array_length(matches_snapshot);

  select pg_catalog.count(*)::integer
  into scored_match_count
  from public.matches as match_row
  where match_row.tournament_id = p_tournament_id
    and (match_row.score_a is not null
      or match_row.score_b is not null
      or match_row.end_scores is not null);

  insert into public.tournament_cancellations (
    tournament_id,
    actor,
    cleared_match_count,
    scored_match_count,
    matches_snapshot,
    entries_snapshot
  ) values (
    p_tournament_id,
    (select auth.uid()),
    cleared_match_count,
    scored_match_count,
    matches_snapshot,
    entries_snapshot
  );

  delete from public.matches as match_row
  where match_row.tournament_id = p_tournament_id;

  delete from public.stage_entries as entry_row
  where entry_row.tournament_id = p_tournament_id;

  update public.tournaments as tournament
  set published_at = null,
      is_public = false
  where tournament.id = p_tournament_id;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'clearedMatchCount', cleared_match_count,
    'scoredMatchCount', scored_match_count
  );
end;
$$;

revoke execute on function public.cancel_tournament(uuid, bigint, text)
  from public, anon, service_role;
grant execute on function public.cancel_tournament(uuid, bigint, text)
  to authenticated;
