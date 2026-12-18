-- Organizer v2 S05 A4: save a pending template or clear a division's Stage Plan.
-- Contract: docs/organizer-setup-impl-plan.md §5l A4.
-- Sources: set_division_quick_setup_applied_v1 (20261130090000) for the
-- owner checks and division lock, and clear_and_replace_division_stage_plan_v1
-- (20261129090000) for the clear checks, guards and auditing in steps 1–8.
set lock_timeout = '5s';

create function public.set_division_pending_template_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_template_id text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  not_found constant jsonb := pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
begin
  if p_tournament_id is null or p_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  if p_template_id is not null and p_template_id collate pg_catalog."C"
     not in ('groups-round-robin-final', 'groups-double-elim-final') then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Keep unauthorized requests out of the blocking lock, which rechecks ownership.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return not_found;
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return not_found;
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and (tournament.is_public or tournament.published_at is not null)
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'tournament_published');
  end if;

  perform 1 from public.divisions as division
  where division.tournament_id = p_tournament_id and division.id = p_division_id
  for key share;
  if not found then
    return not_found;
  end if;

  -- The owner lock orders this check against concurrent stage-plan writes.
  -- Pending metadata has no schedule revision or event-start check.
  if p_template_id is not null then
    if exists (
      select 1 from public.stages as stage
      where stage.tournament_id = p_tournament_id and stage.division_id = p_division_id
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'has_stages');
    end if;

    insert into public.division_quick_setup as quick_setup
      (division_id, tournament_id, template_id, applied_team_count)
    values (p_division_id, p_tournament_id, p_template_id, null)
    on conflict (division_id) do update
    set template_id = excluded.template_id, applied_team_count = null
    where quick_setup.tournament_id = p_tournament_id;
  else
    update public.division_quick_setup as quick_setup
    set template_id = null, applied_team_count = null
    where quick_setup.tournament_id = p_tournament_id and quick_setup.division_id = p_division_id;

    delete from public.division_quick_setup as quick_setup
    where quick_setup.tournament_id = p_tournament_id and quick_setup.division_id = p_division_id
      and quick_setup.estimated_team_count is null;
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'code', 'saved', 'template_id', p_template_id
  );
end;
$$;

alter function public.set_division_pending_template_v1(uuid, uuid, text) owner to postgres;
revoke all on function public.set_division_pending_template_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.set_division_pending_template_v1(uuid, uuid, text) to authenticated;

create function public.clear_division_stage_plan_v1(
  p_tournament_id uuid,
  p_division_id uuid,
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
  locked_revision bigint;
  cleared_revision bigint;
  started_count bigint;
  cleared_match_count bigint := 0;
  cleared_draw_stage_ids uuid[];
  cleared_stage_count bigint;
begin
  -- 1. Arguments.
  if p_tournament_id is null or p_division_id is null
     or p_expected_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  -- 2. Owner check, then the tournament lock (owner-before-lock inside).
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  -- 3. One revision bump per transaction; refuse to share it.
  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_transaction_state'
    );
  end if;

  select tournament.schedule_revision
  into locked_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if locked_revision is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  -- The application reads revisions as JavaScript numbers.
  if locked_revision >= 9007199254740991 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'version_exhausted'
    );
  end if;

  -- 4. Published (either flag), as a JSON answer (SR10).
  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and (tournament.is_public or tournament.published_at is not null)
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'tournament_published'
    );
  end if;

  -- 5. The division belongs to this tournament.
  if not exists (
    select 1
    from public.divisions as division
    where division.id = p_division_id
      and division.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_found'
    );
  end if;

  -- 6. Compare-and-swap token.
  if p_expected_revision <> locked_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  -- 7. Event-wide start rule (SR3), copied from change_stage_structure
  -- (20261006090000_full_advancement.sql:1174-1183), plus the four
  -- stage-keyed result tables of this division (SR13).
  select pg_catalog.count(*)
  into started_count
  from public.matches as match
  where match.tournament_id = p_tournament_id
    and (
      match.status in ('playing'::public.match_status, 'done'::public.match_status)
      or match.score_a is not null
      or match.score_b is not null
      or match.end_scores is not null
    );

  if started_count > 0
     or exists (
       select 1
       from public.stage_group_confirmations as confirmation
       join public.stages as stage
         on stage.id = confirmation.stage_id
        and stage.tournament_id = confirmation.tournament_id
       where stage.tournament_id = p_tournament_id
         and stage.division_id = p_division_id
     )
     or exists (
       select 1
       from public.stage_group_manual_rankings as ranking
       join public.stages as stage
         on stage.id = ranking.stage_id
        and stage.tournament_id = ranking.tournament_id
       where stage.tournament_id = p_tournament_id
         and stage.division_id = p_division_id
     )
     or exists (
       select 1
       from public.stage_advancement_overrides as override_row
       join public.stages as stage
         on stage.id = override_row.stage_id
        and stage.tournament_id = override_row.tournament_id
       where stage.tournament_id = p_tournament_id
         and stage.division_id = p_division_id
     )
     or exists (
       select 1
       from public.stage_tie_resolutions as resolution
       join public.stages as stage
         on stage.id = resolution.stage_id
        and stage.tournament_id = resolution.tournament_id
       where stage.tournament_id = p_tournament_id
         and stage.division_id = p_division_id
     ) then
    return pg_catalog.jsonb_build_object(
      'version', 1,
      'ok', false,
      'code', 'event_started',
      'startedCount', started_count
    );
  end if;

  -- 8. Clear matches, entries and current draws.
  delete from public.matches as match
  where match.tournament_id = p_tournament_id
    and match.division_id = p_division_id;
  get diagnostics cleared_match_count = row_count;

  delete from public.stage_entries as entry
  where entry.tournament_id = p_tournament_id
    and entry.division_id = p_division_id;

  -- Same audit shape as replace_division_stage_plan_v1 (reason '賽制變更').
  with invalidated as (
    update public.stage_draws as draw
    set is_current = false
    from public.stages as stage
    where draw.stage_id = stage.id
      and draw.tournament_id = p_tournament_id
      and draw.division_id = p_division_id
      and draw.is_current
      and stage.tournament_id = p_tournament_id
      and stage.division_id = p_division_id
    returning draw.stage_id, draw.tournament_id, draw.version, draw.snapshot,
      stage.name as stage_name, stage.stage_order
  ), audited as (
    insert into public.stage_draw_audits (
      stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
      prev_groups, next_groups
    )
    select
      invalidated.stage_id,
      invalidated.tournament_id,
      invalidated.stage_name,
      (select auth.uid()),
      '賽制變更',
      invalidated.version,
      null,
      private.stage_draw_output_v1(invalidated.snapshot),
      null
    from invalidated
  )
  select pg_catalog.array_agg(
    invalidated.stage_id order by invalidated.stage_order, invalidated.stage_id
  )
  into cleared_draw_stage_ids
  from invalidated;

  -- 9. Delete the stages and reset template metadata, retaining any estimate.
  delete from public.stages as stage
  where stage.tournament_id = p_tournament_id and stage.division_id = p_division_id;
  get diagnostics cleared_stage_count = row_count;

  update public.division_quick_setup as quick_setup
  set template_id = null, applied_team_count = null
  where quick_setup.tournament_id = p_tournament_id and quick_setup.division_id = p_division_id;

  delete from public.division_quick_setup as quick_setup
  where quick_setup.tournament_id = p_tournament_id and quick_setup.division_id = p_division_id
    and quick_setup.estimated_team_count is null;

  -- Triggers may already have bumped this transaction's revision. Even when
  -- there were no stages to delete, a successful clear consumes one revision.
  cleared_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if cleared_revision is distinct from locked_revision + 1 then
    raise exception using
      errcode = '40001',
      message = 'clear_division_stage_plan_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'cleared',
    'revision', cleared_revision,
    'clearedMatchCount', cleared_match_count,
    'clearedDrawStageIds', pg_catalog.to_jsonb(coalesce(cleared_draw_stage_ids, array[]::uuid[])),
    'clearedStageCount', cleared_stage_count
  );
end;
$$;

alter function public.clear_division_stage_plan_v1(uuid, uuid, bigint) owner to postgres;
revoke all on function public.clear_division_stage_plan_v1(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.clear_division_stage_plan_v1(uuid, uuid, bigint) to authenticated;

reset lock_timeout;
notify pgrst, 'reload schema';

-- Rollback (run by hand only).
-- stage-template-flow:down:begin
-- set lock_timeout = '5s';
-- drop function if exists public.clear_division_stage_plan_v1(uuid, uuid, bigint);
-- drop function if exists public.set_division_pending_template_v1(uuid, uuid, text);
-- reset lock_timeout;
-- notify pgrst, 'reload schema';
-- stage-template-flow:down:end
