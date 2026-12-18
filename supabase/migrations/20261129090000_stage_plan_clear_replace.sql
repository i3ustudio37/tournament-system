-- Organizer v2 S09 A (D3, U2): clear one division's schedule and draws, then
-- replace its Stage Plan, in one transaction.
-- Contract: docs/organizer-setup-impl-plan.md §5h「A. 資料庫與儲存」(steps 1-11)
-- and the 2026-11-22 security review dispositions SR1-SR3, SR10-SR13.
--
-- Adds, and only adds (plan §2 migration rules 1-2):
--   * RPC public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)
-- No existing function, table, policy or trigger is redefined. The plan write
-- itself is the existing public.replace_division_stage_plan_v1 (latest
-- definition: 20261110090000_draws_extra_ends.sql), called unchanged with its
-- own revision comparison.
--
-- Why a new RPC: replace_division_stage_plan_v1 refuses a division that has
-- matches (existing_matches). A structural edit the organiser has confirmed
-- must clear the division's matches, stage entries and current draws first,
-- and that clear must never survive a rejected plan.
--
-- Order (contract steps):
--   1  any null argument                                -> invalid_payload
--   2  private.lock_owned_tournament refuses              -> not_found
--      (not signed in, not the owner, no such tournament: one code)
--   3  revision marker already names this tournament    -> invalid_transaction_state
--      schedule_revision >= 9007199254740991            -> version_exhausted
--   4  is_public or published_at is not null            -> tournament_published (JSON)
--   5  division not in this tournament                  -> not_found
--   6  p_expected_revision <> schedule_revision         -> stale_revision
--   7  any match of the WHOLE tournament playing, done or scored (same rule as
--      change_stage_structure, 20261006090000_full_advancement.sql:1174-1183),
--      or a row in stage_group_confirmations, stage_group_manual_rankings,
--      stage_advancement_overrides or stage_tie_resolutions for a stage of
--      this division                                   -> event_started
--   8  delete the division's matches and stage_entries; retire every current
--      draw of the division with a '賽制變更' audit row
--   9  re-read schedule_revision (step 8 may have moved it by one) and call
--      replace_division_stage_plan_v1 with it
--  10  steps 8-9 run in one sub-transaction. Any ok:false from the inner call
--      is raised as SQLSTATE ZS091 and only that SQLSTATE is caught, which
--      rolls step 8 back before the JSON answer. 40001, 42501, 55000 and 22023
--      (and anything else) are not caught and abort the call.
--  11  success: {version, ok, code:'applied', revision, stage_count,
--      clearedMatchCount, clearedDrawStageIds}; revision must equal
--      p_expected_revision + 1, otherwise 40001.
--
-- Security notes:
--   * SECURITY DEFINER bypasses RLS, so every DELETE / UPDATE names both
--     p_tournament_id and p_division_id; stage_draws is also joined through
--     public.stages for the same pair (SR12).
--   * The advisory lock is taken before any row is read for a decision
--     (lock_owned_tournament rejects non-owners before it blocks).
--   * The inner call runs as the function owner but auth.uid() is still the
--     caller, so replace_division_stage_plan_v1 repeats its own owner check.
set lock_timeout = '5s';

create function public.clear_and_replace_division_stage_plan_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_expected_revision bigint,
  p_payload jsonb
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
  reread_revision bigint;
  applied_revision bigint;
  started_count bigint;
  cleared_match_count bigint := 0;
  cleared_draw_stage_ids uuid[];
  inner_result jsonb;
  failure_code text;
begin
  -- 1. Arguments.
  if p_tournament_id is null or p_division_id is null
     or p_expected_revision is null or p_payload is null then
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

  -- 8-10. Clear, then apply, in one sub-transaction (SR1).
  begin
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

    -- 9. Deleting matches or entries moved the revision by one through the
    -- schedule-revision triggers; the inner call keeps its own comparison.
    select tournament.schedule_revision
    into reread_revision
    from public.tournaments as tournament
    where tournament.id = p_tournament_id;

    inner_result := public.replace_division_stage_plan_v1(
      p_tournament_id, p_division_id, reread_revision, p_payload
    );

    if inner_result is null
       or pg_catalog.jsonb_typeof(inner_result) <> 'object'
       or (inner_result -> 'ok') is distinct from 'true'::jsonb then
      raise exception using
        errcode = 'ZS091',
        message = coalesce(inner_result ->> 'code', 'unknown');
    end if;
  exception
    when sqlstate 'ZS091' then
      get stacked diagnostics failure_code = message_text;
      return pg_catalog.jsonb_build_object(
        'version', 1,
        'ok', false,
        'code', case
          when failure_code in ('stale_revision', 'existing_matches') then 'stale_revision'
          else 'invalid_payload'
        end
      );
  end;

  -- 11. Exactly one revision step for the whole call (SR2).
  if pg_catalog.jsonb_typeof(inner_result -> 'revision') is distinct from 'number' then
    raise exception using
      errcode = '40001',
      message = 'clear_and_replace_division_stage_plan_v1 revision invariant failed';
  end if;
  applied_revision := (inner_result ->> 'revision')::bigint;
  if applied_revision is distinct from p_expected_revision + 1 then
    raise exception using
      errcode = '40001',
      message = 'clear_and_replace_division_stage_plan_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'applied',
    'revision', applied_revision,
    'stage_count', inner_result -> 'stage_count',
    'clearedMatchCount', cleared_match_count,
    'clearedDrawStageIds', pg_catalog.to_jsonb(
      coalesce(cleared_draw_stage_ids, array[]::uuid[])
    )
  );
end;
$$;

alter function public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)
  owner to postgres;
revoke all on function public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb)
  to authenticated;

reset lock_timeout;

-- Rollback (run by hand only; the rollback pgTAP executes these lines).
-- stage-plan-clear-replace:down:begin
-- drop function if exists public.clear_and_replace_division_stage_plan_v1(uuid, uuid, bigint, jsonb);
-- stage-plan-clear-replace:down:end
