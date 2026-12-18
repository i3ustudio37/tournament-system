-- M34: allow unstarted elimination advancement without a draw snapshot.
create or replace function public.withdraw_advancement_v1(
  p_tournament_id uuid,
  p_target_stage_id uuid,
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
  target_division_id uuid;
  target_stage_order integer;
  target_format text;
  target_stage_name text;
  current_draw public.stage_draws%rowtype;
  expected_matches integer;
  changed integer;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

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
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if current_revision is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  -- The bigint ceiling is reported as stale_revision: invalid_payload is not
  -- one of this RPC's codes, and no caller can hold a revision beyond it.
  if p_expected_revision is null or p_expected_revision <> current_revision
     or p_expected_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  select stage.division_id, stage.stage_order, stage.format::text, stage.name
  into target_division_id, target_stage_order, target_format, target_stage_name
  from public.stages as stage
  where stage.id = p_target_stage_id
    and stage.tournament_id = p_tournament_id;
  if p_target_stage_id is null or target_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if target_stage_order <= 1 or not exists (
    select 1
    from public.stages as previous_stage
    where previous_stage.tournament_id = p_tournament_id
      and previous_stage.division_id = target_division_id
      and previous_stage.stage_order = target_stage_order - 1
  ) or target_format not in ('single_elim', 'double_elim') then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_submitted');
  end if;

  select draw.* into current_draw
  from public.stage_draws as draw
  where draw.tournament_id = p_tournament_id
    and draw.stage_id = p_target_stage_id
    and draw.is_current;
  if current_draw.id is not null then
    if current_draw.snapshot ->> 'kind' is distinct from 'advancement' then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_submitted');
    end if;
    select draw.* into current_draw
    from public.stage_draws as draw
    where draw.id = current_draw.id
    for update;
  elsif not exists (
    select 1 from public.stage_entries as entry
    where entry.tournament_id = p_tournament_id
      and entry.division_id = target_division_id
      and entry.stage_id = p_target_stage_id
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_submitted');
  end if;

  if exists (
    select 1
    from public.matches as match_row
    join public.stages as stage
      on stage.id = match_row.stage_id
     and stage.tournament_id = p_tournament_id
     and stage.division_id = target_division_id
     and stage.stage_order >= target_stage_order
    where match_row.tournament_id = p_tournament_id
      and match_row.division_id = target_division_id
      and (match_row.status <> 'pending'::public.match_status
        or match_row.score_a is not null
        or match_row.score_b is not null
        or match_row.end_scores is not null
        or match_row.actual_started_at is not null)
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'already_started');
  end if;

  delete from public.stage_entries as entry
  using public.stages as stage
  where entry.tournament_id = p_tournament_id
    and entry.division_id = target_division_id
    and stage.id = entry.stage_id
    and stage.tournament_id = p_tournament_id
    and stage.division_id = target_division_id
    and stage.stage_order >= target_stage_order;

  select pg_catalog.count(*)::integer
  into expected_matches
  from public.matches as match_row
  join public.stages as stage
    on stage.id = match_row.stage_id
   and stage.tournament_id = p_tournament_id
   and stage.division_id = target_division_id
   and stage.stage_order >= target_stage_order
  where match_row.tournament_id = p_tournament_id
    and match_row.division_id = target_division_id
    and (match_row.team_a_id is not null or match_row.team_b_id is not null);

  -- CAS as in correct_match_score_v2: only unstarted pending rows change, and
  -- every seated row must change, otherwise the whole call rolls back.
  update public.matches as match_row
  set team_a_id = null,
      team_b_id = null
  from public.stages as stage
  where match_row.tournament_id = p_tournament_id
    and match_row.division_id = target_division_id
    and stage.id = match_row.stage_id
    and stage.tournament_id = p_tournament_id
    and stage.division_id = target_division_id
    and stage.stage_order >= target_stage_order
    and (match_row.team_a_id is not null or match_row.team_b_id is not null)
    and match_row.score_a is null
    and match_row.score_b is null
    and match_row.end_scores is null
    and match_row.status = 'pending'::public.match_status
    and match_row.actual_started_at is null;
  get diagnostics changed = row_count;
  if changed <> expected_matches then
    raise exception using errcode = '40001', message = 'withdraw_advancement_v1 match CAS failed';
  end if;

  -- Keep draw history; only clear the current pointer.
  update public.stage_draws as draw
  set is_current = false
  from public.stages as stage
  where draw.tournament_id = p_tournament_id
    and draw.division_id = target_division_id
    and draw.is_current
    and stage.id = draw.stage_id
    and stage.tournament_id = p_tournament_id
    and stage.division_id = target_division_id
    and stage.stage_order >= target_stage_order;

  if current_draw.id is not null then
  insert into public.stage_draw_audits (
    stage_id, tournament_id, stage_name, actor, reason,
    prev_version, next_version, prev_groups, next_groups
  ) values (
    p_target_stage_id, p_tournament_id, target_stage_name, (select auth.uid()),
    '撤回晉級', current_draw.version, null, current_draw.snapshot, null
  );
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'withdraw_advancement_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'revision', next_revision
  );
end;
$$;

alter function public.withdraw_advancement_v1(uuid, uuid, bigint) owner to postgres;
revoke all on function public.withdraw_advancement_v1(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.withdraw_advancement_v1(uuid, uuid, bigint) to authenticated;
