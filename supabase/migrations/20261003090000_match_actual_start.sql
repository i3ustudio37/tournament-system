-- Explicit start/undo for published matches. The existing revision trigger
-- supplies the one-per-transaction increment; this RPC asserts that fence.
alter table public.matches add column actual_started_at timestamptz;

alter table public.matches
  add constraint matches_actual_started_requires_start
  check (status <> 'pending' or actual_started_at is null);

create function public.set_match_start_v1(
  p_tournament_id uuid,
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
  expected jsonb;
  action text;
  target_id uuid;
  expected_tournament_id uuid;
  expected_division_id uuid;
  expected_stage_id uuid;
  expected_match_key text;
  expected_team_a uuid;
  expected_team_b uuid;
  expected_score_a integer;
  expected_score_b integer;
  expected_end_scores jsonb;
  expected_status public.match_status;
  expected_started_at timestamptz;
  target public.matches%rowtype;
  stage_row public.stages%rowtype;
  marker text;
  revision bigint;
  mode text;
  points_to_win integer;
  ends_limit integer;
  resolution jsonb;
  resolved_target jsonb;
  next_status public.match_status;
  next_score integer;
  next_started_at timestamptz;
  affected integer;
begin
  -- Guard object types before invoking the closed-key helper, whose object-key
  -- enumeration must never receive a scalar or array. Reject SQL/JSON NULLs.
  if p_expected_revision is null or p_expected_revision < 0
     or p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or pg_catalog.jsonb_typeof(p_payload) is distinct from 'object' then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if private.atomic_score_closed_keys_v1(p_payload, array['version','action','expected']) is distinct from true
     or private.atomic_score_int_v1(p_payload -> 'version') is distinct from 1
     or pg_catalog.jsonb_typeof(p_payload -> 'action') is distinct from 'string'
     or coalesce(p_payload ->> 'action','') not in ('start','undo')
     or pg_catalog.jsonb_typeof(p_payload -> 'expected') is distinct from 'object' then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  expected := p_payload -> 'expected';
  action := p_payload ->> 'action';
  if private.atomic_score_closed_keys_v1(expected, array[
       'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id',
       'score_a','score_b','end_scores','status','actual_started_at']) is distinct from true then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  target_id := private.atomic_score_uuid_v1(expected -> 'id');
  expected_tournament_id := private.atomic_score_uuid_v1(expected -> 'tournament_id');
  expected_division_id := private.atomic_score_uuid_v1(expected -> 'division_id');
  expected_stage_id := private.atomic_score_uuid_v1(expected -> 'stage_id');
  expected_match_key := expected ->> 'match_key';
  expected_team_a := private.atomic_score_uuid_v1(expected -> 'team_a_id');
  expected_team_b := private.atomic_score_uuid_v1(expected -> 'team_b_id');
  expected_score_a := private.atomic_score_int_v1(expected -> 'score_a');
  expected_score_b := private.atomic_score_int_v1(expected -> 'score_b');
  expected_end_scores := case when pg_catalog.jsonb_typeof(expected -> 'end_scores') = 'null'
    then null else expected -> 'end_scores' end;
  if target_id is null or expected_tournament_id is null
     or expected_division_id is null or expected_stage_id is null
     or pg_catalog.jsonb_typeof(expected -> 'match_key') is distinct from 'string'
     or pg_catalog.length(expected_match_key) not between 1 and 128
     or (pg_catalog.jsonb_typeof(expected -> 'team_a_id') is distinct from 'null' and expected_team_a is null)
     or (pg_catalog.jsonb_typeof(expected -> 'team_b_id') is distinct from 'null' and expected_team_b is null)
     or (pg_catalog.jsonb_typeof(expected -> 'score_a') is distinct from 'null' and expected_score_a is null)
     or (pg_catalog.jsonb_typeof(expected -> 'score_b') is distinct from 'null' and expected_score_b is null)
     or coalesce(pg_catalog.jsonb_typeof(expected -> 'end_scores'),'') not in ('null','array')
     or pg_catalog.jsonb_typeof(expected -> 'status') is distinct from 'string'
     or coalesce(expected ->> 'status','') not in ('pending','playing','done')
     or coalesce(pg_catalog.jsonb_typeof(expected -> 'actual_started_at'),'') not in ('null','string') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  expected_status := (expected ->> 'status')::public.match_status;
  if pg_catalog.jsonb_typeof(expected -> 'actual_started_at') = 'string' then
    -- An expected timestamp is an ISO instant, never a PostgreSQL relative
    -- time token or a date whose meaning depends on the session time zone.
    if (expected ->> 'actual_started_at') !~
       '^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$' then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    begin
      expected_started_at := (expected ->> 'actual_started_at')::timestamptz;
    exception when data_exception then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end;
  end if;

  -- Do not let another tenant's UUID become a blocking lock handle. The helper
  -- checks ownership again after taking the shared tournament advisory lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;
  if private.lock_owned_tournament(p_tournament_id) is distinct from true then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
  end if;
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  if revision is distinct from p_expected_revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;
  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_published');
  end if;

  select match.* into target from public.matches as match
  where match.id = target_id and match.tournament_id = p_tournament_id
    and match.tournament_id = expected_tournament_id
    and match.division_id = expected_division_id
    and match.stage_id = expected_stage_id and match.match_key = expected_match_key;
  if not found then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;
  select stage.* into stage_row from public.stages as stage
  where stage.id = target.stage_id and stage.tournament_id = p_tournament_id
    and stage.division_id = target.division_id;
  if not found then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;
  if target.team_a_id is distinct from expected_team_a
     or target.team_b_id is distinct from expected_team_b
     or target.score_a is distinct from expected_score_a
     or target.score_b is distinct from expected_score_b
     or target.end_scores is distinct from expected_end_scores
     or target.status is distinct from expected_status
     or target.actual_started_at is distinct from expected_started_at then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;

  if action = 'start' then
    if target.status is distinct from 'pending'::public.match_status
       or target.score_a is not null or target.score_b is not null
       or target.end_scores is not null or target.actual_started_at is not null
       or target.team_a_id is null or target.team_b_id is null
       or target.team_a_id = target.team_b_id then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_startable');
    end if;
    mode := stage_row.config #>> '{time,mode}';
    points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
    ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');
    if private.atomic_score_state_valid_v1(
      mode, points_to_win, ends_limit, 0, 0, null, 'playing', false
    ) is distinct from true then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_config');
    end if;
    resolution := private.atomic_score_resolve_v1(target.stage_id, target.id, 0, 0, null, 'playing');
    if (resolution -> 'ok') is distinct from 'true'::jsonb then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph');
    end if;
    -- Only the target's resolved teams matter. Existing unresolved bye feeds
    -- elsewhere are neither a reason to reject nor permission to write them.
    select item.value into resolved_target
    from pg_catalog.jsonb_array_elements(resolution -> 'rows') as item(value)
    where private.atomic_score_uuid_v1(item.value -> 'match_id') = target.id;
    if found then
      if private.atomic_score_uuid_v1(resolved_target -> 'new_a') is distinct from target.team_a_id
         or private.atomic_score_uuid_v1(resolved_target -> 'new_b') is distinct from target.team_b_id then
        return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_startable');
      end if;
    elsif target.conditional is distinct from false then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_startable');
    end if;
    next_status := 'playing';
    next_score := 0;
    next_started_at := pg_catalog.date_trunc('second', pg_catalog.now());
  else
    -- Undo does not invoke the resolver: no decided result is being changed.
    if target.status is distinct from 'playing'::public.match_status
       or target.score_a is distinct from 0 or target.score_b is distinct from 0
       or target.end_scores is not null or target.actual_started_at is null then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_undoable');
    end if;
    next_status := 'pending';
    next_score := null;
    next_started_at := null;
  end if;

  -- First DML; repeat the complete identity and exact target CAS in the write.
  update public.matches as match set
    status = next_status, score_a = next_score, score_b = next_score,
    end_scores = null, actual_started_at = next_started_at
  where match.id = target_id and match.tournament_id = p_tournament_id
    and match.tournament_id = expected_tournament_id
    and match.division_id is not distinct from expected_division_id
    and match.stage_id is not distinct from expected_stage_id
    and match.match_key is not distinct from expected_match_key
    and match.team_a_id is not distinct from expected_team_a
    and match.team_b_id is not distinct from expected_team_b
    and match.score_a is not distinct from expected_score_a
    and match.score_b is not distinct from expected_score_b
    and match.end_scores is not distinct from expected_end_scores
    and match.status is not distinct from expected_status
    and match.actual_started_at is not distinct from expected_started_at;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception using errcode='40001', message='match start target CAS failed';
  end if;
  select tournament.schedule_revision into revision
  from public.tournaments as tournament where tournament.id = p_tournament_id;
  if revision is distinct from p_expected_revision + 1 then
    raise exception using errcode='40001', message='match start revision invariant failed';
  end if;
  if not exists (
    select 1 from public.matches as match
    where match.id = target_id and match.tournament_id = p_tournament_id
      and match.division_id is not distinct from expected_division_id
      and match.stage_id is not distinct from expected_stage_id
      and match.match_key is not distinct from expected_match_key
      and match.team_a_id is not distinct from expected_team_a
      and match.team_b_id is not distinct from expected_team_b
      and match.status is not distinct from next_status
      and match.score_a is not distinct from next_score
      and match.score_b is not distinct from next_score
      and match.end_scores is null
      and match.actual_started_at is not distinct from next_started_at
  ) then
    raise exception using errcode='40001', message='match start poststate failed';
  end if;
  return pg_catalog.jsonb_build_object(
    'version',1,'ok',true,'code','applied','action',action,
    'revision',revision,'actual_started_at',next_started_at);
end;
$$;

revoke all on function public.set_match_start_v1(uuid,bigint,jsonb)
  from public, anon, service_role;
grant execute on function public.set_match_start_v1(uuid,bigint,jsonb)
  to authenticated;
