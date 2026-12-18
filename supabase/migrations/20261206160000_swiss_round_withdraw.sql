-- W6 (#584): withdraw the latest unstarted Swiss round under the tournament CAS lock.
set lock_timeout = '5s';

alter table public.operation_log drop constraint operation_log_action_check;
alter table public.operation_log add constraint operation_log_action_check check (action in (
  'call', 'cancel_call', 'move_court', 'start', 'undo_start', 'score', 'forfeit', 'correct', 'void',
  'court_disable', 'court_enable', 'announce', 'announce_delete', 'swiss_draw', 'advance', 'withdraw_advance',
  'redraw', 'override', 'override_revert', 'withdraw', 'reinstate', 'undo_score', 'swiss_withdraw'
));

create function public.withdraw_swiss_round_v1(
  p_tournament_id uuid,
  p_division_id uuid,
  p_stage_id uuid,
  p_round_no integer,
  p_expected_revision bigint
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  stage_row public.stages%rowtype;
  snapshot_row public.swiss_round_snapshots%rowtype;
  has_snapshot boolean;
  marker text;
  current_revision bigint;
  published boolean;
  latest_round numeric;
  target_key_pattern text;
  round_ids uuid[];
  game_ids uuid[];
  game_count integer;
  actual_games jsonb;
  actual_bye jsonb;
  originals jsonb;
  deleted_ids uuid[];
  entrant_count integer;
  expected_slots integer;
  conflict_no integer;
  occupancy_minutes integer;
  calls_count integer;
  outbox_ids uuid[];
  affected_count integer;
  next_revision bigint;
begin
  if (select auth.uid()) is null or private.lock_owned_tournament(p_tournament_id) is distinct from true then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker, '') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_transaction_state');
  end if;

  select stage.* into stage_row from public.stages as stage
  where stage.tournament_id = p_tournament_id and stage.division_id = p_division_id and stage.id = p_stage_id;
  if not found then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if stage_row.format <> 'swiss' then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_swiss');
  end if;

  select tournament.schedule_revision, tournament.published_at is not null into current_revision, published
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  if p_expected_revision >= 9007199254740991 or current_revision >= 9007199254740991 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'version_exhausted');
  end if;
  if p_expected_revision is distinct from current_revision then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_revision', 'revision', current_revision);
  end if;
  if not published then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_published');
  end if;

  -- Use the same reservation shape as persist_swiss_round_v1 to exclude future slots.
  with swiss_rows as (
    select match.*, pg_catalog.substring(match.match_key, '^swiss:r([0-9]+):m[0-9]+$')::numeric as key_round
    from public.matches as match
    where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = p_stage_id
  )
  select pg_catalog.max(match.key_round) into latest_round from swiss_rows as match
  where not (match.key_round = match.round_no and match.round_no >= 2
    and match.team_a_id is null and match.team_b_id is null and match.match_no is not null
    and match.court_no is not null and match.scheduled_at is not null and match.status = 'pending'
    and match.actual_started_at is null and match.score_a is null and match.score_b is null
    and match.end_scores is null and not match.conditional);
  if p_round_no is null or p_round_no < 2 or p_round_no is distinct from latest_round then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_latest_round');
  end if;

  -- Include inconsistent keys in the target set so they cause a refusal.
  target_key_pattern := '^swiss:r0*' || p_round_no::text || ':m[0-9]+$';
  select pg_catalog.array_agg(match.id order by match.id) into round_ids
  from public.matches as match
  where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = p_stage_id
    and (match.round_no = p_round_no or match.match_key ~ target_key_pattern);

  if exists (
    select 1 from public.matches as match
    where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = p_stage_id
      and match.id = any(round_ids)
      and (match.status <> 'pending' or match.actual_started_at is not null
        or match.score_a is not null or match.score_b is not null or match.end_scores is not null)
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'round_started');
  end if;

  if exists (
    select 1 from public.stages as later
    where later.tournament_id = p_tournament_id and later.division_id = p_division_id
      and later.stage_order > stage_row.stage_order
      and (exists (
        select 1 from public.stage_entries as entry
        where entry.tournament_id = p_tournament_id and entry.division_id = p_division_id and entry.stage_id = later.id
      ) or exists (
        select 1 from public.stage_draws as draw
        where draw.tournament_id = p_tournament_id and draw.division_id = p_division_id and draw.stage_id = later.id
          and draw.is_current and draw.snapshot ->> 'kind' = 'advancement'
      ) or exists (
        select 1 from public.matches as match
        where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = later.id
          and (match.status <> 'pending' or match.actual_started_at is not null
            or match.score_a is not null or match.score_b is not null or match.end_scores is not null)
      ))
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'advancement_submitted');
  end if;

  with round_matches as (
    select match.*,
      (match.team_a_id is not null and match.team_b_id is not null and match.team_a_id <> match.team_b_id
        and match.court_no is not null and match.scheduled_at is not null and match.match_no is not null) as is_game,
      ((match.team_a_id is null) <> (match.team_b_id is null)
        and match.court_no is null and match.scheduled_at is null and match.match_no is null) as is_bye
    from public.matches as match
    where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = p_stage_id
      and match.id = any(round_ids) and match.round_no = p_round_no
      and match.match_key ~ ('^swiss:r' || p_round_no::text || ':m[1-9][0-9]*$')
      and match.group_no is null and not match.conditional
  )
  select pg_catalog.array_agg(match.id) filter (where match.is_game),
    pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', match.id, 'match_key', match.match_key,
      'team_a_id', match.team_a_id, 'team_b_id', match.team_b_id) order by match.match_key) filter (where match.is_game),
    (pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('match_key', match.match_key,
      'team_id', coalesce(match.team_a_id, match.team_b_id))) filter (where match.is_bye)) -> 0
  into game_ids, actual_games, actual_bye from round_matches as match;

  game_count := coalesce(pg_catalog.cardinality(game_ids), 0);
  if game_count = 0 or pg_catalog.cardinality(round_ids) <> game_count + (actual_bye is not null)::integer then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_snapshot');
  end if;

  select snapshot.* into snapshot_row from public.swiss_round_snapshots as snapshot
  where snapshot.tournament_id = p_tournament_id and snapshot.division_id = p_division_id
    and snapshot.stage_id = p_stage_id and snapshot.round_no = p_round_no;
  has_snapshot := found;

  if has_snapshot then
    if snapshot_row.filled_matches is distinct from actual_games
      or snapshot_row.bye_match is distinct from actual_bye
      or exists (select 1 from public.matches as match where match.tournament_id = p_tournament_id
        and match.id = any(snapshot_row.deleted_reservation_ids)) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_snapshot');
    end if;
    originals := snapshot_row.original_reservations;
    deleted_ids := snapshot_row.deleted_reservation_ids;
  else
    -- Older drawn rounds did not save pre-call coordinates. Use the current
    -- coordinates only when the full pre-W5 reservation shape can be rebuilt.
    select pg_catalog.count(*) into entrant_count from public.stage_entries as entry
    where entry.tournament_id = p_tournament_id and entry.division_id = p_division_id and entry.stage_id = p_stage_id;
    if entrant_count = 0 then
      select pg_catalog.count(distinct side.team_id) into entrant_count
      from public.matches as match
      cross join lateral (values (match.team_a_id), (match.team_b_id)) as side(team_id)
      where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = p_stage_id
        and match.round_no = 1 and match.match_key ~ '^swiss:r1:m[0-9]+$';
    end if;
    if entrant_count / 2 <> game_count then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_snapshot');
    end if;
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match) || '{"team_a_id":null,"team_b_id":null}'::jsonb)
    into originals from public.matches as match
    where match.tournament_id = p_tournament_id and match.division_id = p_division_id
      and match.stage_id = p_stage_id and match.id = any(game_ids);
    deleted_ids := array[]::uuid[];
  end if;

  if not has_snapshot or snapshot_row.path = 'reserved' then
    -- Recheck bound IDs, keys and the complete empty-slot shape before DML.
    expected_slots := game_count + pg_catalog.cardinality(deleted_ids);
    if pg_catalog.jsonb_array_length(originals) <> expected_slots or exists (
      with saved as (
        select * from pg_catalog.jsonb_populate_recordset(null::public.matches, originals)
      )
      select 1 from pg_catalog.generate_series(1, expected_slots) as slot(number)
      left join saved as original on original.match_key = 'swiss:r' || p_round_no || ':m' || slot.number
      left join public.matches as current on current.tournament_id = p_tournament_id and current.division_id = p_division_id
        and current.stage_id = p_stage_id and current.round_no = p_round_no and current.id = original.id
      where original.id is null or original.tournament_id is distinct from p_tournament_id
        or original.division_id is distinct from p_division_id or original.stage_id is distinct from p_stage_id
        or original.round_no is distinct from p_round_no or original.group_no is not null
        or original.status is distinct from 'pending'::public.match_status or original.conditional is distinct from false
        or original.team_a_id is not null or original.team_b_id is not null
        or original.match_no is null or original.court_no is null or original.scheduled_at is null
        or original.score_a is not null or original.score_b is not null or original.end_scores is not null
        or original.actual_started_at is not null
        or case when slot.number <= game_count then
          not (original.id = any(game_ids)) or current.match_key is distinct from original.match_key
        else not (original.id = any(deleted_ids)) end
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_snapshot');
    end if;

    occupancy_minutes := private.stage_occupancy_minutes_v1(stage_row.config);
    with saved as (
      select * from pg_catalog.jsonb_populate_recordset(null::public.matches, originals)
    )
    select original.match_no into conflict_no from saved as original
    where not exists (
      select 1 from public.division_courts as court
      where court.tournament_id = p_tournament_id and court.division_id = p_division_id and court.court_no = original.court_no
    ) or exists (
      select 1 from public.matches as other
      join public.stages as other_stage on other_stage.id = other.stage_id
        and other_stage.tournament_id = other.tournament_id and other_stage.division_id = other.division_id
      where other.tournament_id = p_tournament_id and other.id <> original.id
        and (other.match_no = original.match_no or (not (other.id = any(round_ids)) and other.court_no = original.court_no
          and private.schedule_ranges_overlap_v1(original.scheduled_at, occupancy_minutes,
            other.scheduled_at, private.stage_occupancy_minutes_v1(other_stage.config))))
    ) or exists (
      select 1 from saved as other where other.id <> original.id
        and (other.match_no = original.match_no or (other.court_no = original.court_no
          and private.schedule_ranges_overlap_v1(original.scheduled_at, occupancy_minutes, other.scheduled_at, occupancy_minutes)))
    ) order by original.match_no limit 1;
    if found then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'reservation_conflict', 'match_no', conflict_no);
    end if;
  end if;

  select pg_catalog.count(*) into calls_count from public.match_calls as call
  where call.tournament_id = p_tournament_id and call.match_id = any(round_ids);

  -- Lock pending rows against dispatch completion before counting. A row already
  -- sent while we waited is excluded. The match IDs come from the scoped round.
  select pg_catalog.array_agg(pending.id) into outbox_ids from (
    select outbox.id from public.push_outbox as outbox
    where outbox.tournament_id = p_tournament_id and outbox.match_id = any(round_ids)
      and outbox.sent_at is null
      and outbox.kind in ('match_called', 'match_changed', 'match_advanced', 'match_started', 'match_result')
    order by outbox.id for update
  ) as pending;
  outbox_ids := coalesce(outbox_ids, array[]::uuid[]);

  -- First DML. A failed row-count assertion always rolls back the whole write.
  update public.push_outbox as outbox
  set sent_at = pg_catalog.now(), last_error = 'cancelled', claim_token = null
  where outbox.tournament_id = p_tournament_id and outbox.match_id = any(round_ids) and outbox.id = any(outbox_ids);
  get diagnostics affected_count = row_count;
  if affected_count <> pg_catalog.cardinality(outbox_ids) then
    raise exception using errcode = '40001', message = 'Swiss round notifications changed';
  end if;

  delete from public.match_calls as call where call.tournament_id = p_tournament_id and call.match_id = any(round_ids);
  get diagnostics affected_count = row_count;
  if affected_count <> calls_count then
    raise exception using errcode = '40001', message = 'Swiss round calls changed';
  end if;

  delete from public.matches as match
  where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = p_stage_id
    and match.round_no = p_round_no and match.id = any(round_ids)
    and (snapshot_row.path = 'insert' or not (match.id = any(game_ids)));
  get diagnostics affected_count = row_count;
  if affected_count <> (case when snapshot_row.path = 'insert' then pg_catalog.cardinality(round_ids)
      else (actual_bye is not null)::integer end) then
    raise exception using errcode = '40001', message = 'Swiss round fixtures changed';
  end if;

  if not has_snapshot or snapshot_row.path = 'reserved' then
    update public.matches as match
    set team_a_id = original.team_a_id, team_b_id = original.team_b_id, group_no = original.group_no,
        score_a = original.score_a, score_b = original.score_b, end_scores = original.end_scores,
        status = original.status, actual_started_at = original.actual_started_at, actual_finished_at = original.actual_finished_at,
        match_no = original.match_no, court_no = original.court_no, scheduled_at = original.scheduled_at,
        exact_time = original.exact_time, conditional = original.conditional, schedule_locked = original.schedule_locked,
        generated_court_no = original.generated_court_no, generated_scheduled_at = original.generated_scheduled_at
    from pg_catalog.jsonb_populate_recordset(null::public.matches, originals) as original
    where match.tournament_id = p_tournament_id and match.division_id = p_division_id and match.stage_id = p_stage_id
      and match.round_no = p_round_no and match.id = original.id and match.id = any(game_ids);
    get diagnostics affected_count = row_count;
    if affected_count <> game_count then
      raise exception using errcode = '40001', message = 'Swiss round reservations changed';
    end if;

    insert into public.matches (id, tournament_id, division_id, stage_id, match_key, round_no, group_no,
      team_a_id, team_b_id, score_a, score_b, end_scores, court_no, scheduled_at, exact_time, status, conditional,
      match_no, actual_started_at, schedule_locked, generated_court_no, generated_scheduled_at, actual_finished_at)
    select original.id, p_tournament_id, p_division_id, p_stage_id, original.match_key, p_round_no, original.group_no,
      original.team_a_id, original.team_b_id, original.score_a, original.score_b, original.end_scores, original.court_no,
      original.scheduled_at, original.exact_time, original.status, original.conditional, original.match_no,
      original.actual_started_at, original.schedule_locked, original.generated_court_no,
      original.generated_scheduled_at, original.actual_finished_at
    from pg_catalog.jsonb_populate_recordset(null::public.matches, originals) as original
    where original.id = any(deleted_ids);
    get diagnostics affected_count = row_count;
    if affected_count <> pg_catalog.cardinality(deleted_ids) then
      raise exception using errcode = '40001', message = 'Swiss round tail reservations changed';
    end if;
  end if;

  perform private.log_operation_v1(p_tournament_id, 'swiss_withdraw', p_division_id, p_stage_id, null, null, null, null,
    pg_catalog.jsonb_build_object('stage_name', stage_row.name, 'round_no', p_round_no, 'match_count', game_count,
      'division_name', (select name from public.divisions where tournament_id = p_tournament_id and id = p_division_id)));
  if (select pg_catalog.count(*) from public.operation_log as log
      where log.tournament_id = p_tournament_id and log.division_id = p_division_id and log.stage_id = p_stage_id
        and log.action = 'swiss_withdraw' and log.txid = pg_catalog.txid_current()) <> 1 then
    raise exception using errcode = '40001', message = 'Swiss round withdrawal audit was not recorded';
  end if;

  delete from public.swiss_round_snapshots as snapshot
  where snapshot.tournament_id = p_tournament_id and snapshot.division_id = p_division_id
    and snapshot.stage_id = p_stage_id and snapshot.round_no = p_round_no;
  get diagnostics affected_count = row_count;
  if affected_count <> has_snapshot::integer then
    raise exception using errcode = '40001', message = 'Swiss round snapshot changed';
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision is distinct from p_expected_revision + 1 then
    raise exception using errcode = '40001', message = 'Swiss round withdrawal revision changed';
  end if;
  return pg_catalog.jsonb_build_object('version', 1, 'ok', true, 'code', null, 'revision', next_revision);
end;
$$;

alter function public.withdraw_swiss_round_v1(uuid, uuid, uuid, integer, bigint) owner to postgres;
revoke all on function public.withdraw_swiss_round_v1(uuid, uuid, uuid, integer, bigint) from public, anon, authenticated, service_role;
grant execute on function public.withdraw_swiss_round_v1(uuid, uuid, uuid, integer, bigint) to authenticated;
