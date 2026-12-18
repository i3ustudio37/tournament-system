-- M28: additive concurrency guards; all v1 functions remain unchanged.

create function public.correct_match_score_v2(
  p_tournament_id uuid,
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
  next_state jsonb;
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
  next_score_a integer;
  next_score_b integer;
  next_end_scores jsonb;
  next_status public.match_status;
  target public.matches%rowtype;
  stage_row public.stages%rowtype;
  revision bigint;
  locked_revision bigint;
  marker text;
  mode text;
  points_to_win integer;
  ends_limit integer;
  resolution jsonb;
  changed jsonb;
  blocked jsonb;
  update_row jsonb;
  affected integer;
  updated_count integer := 1;
  allow_reopen boolean := false;
  entry_plan jsonb;
  draw_plan jsonb;
  draw_version integer;
begin
  -- Cheap, non-blocking root validation.
  if p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or not private.atomic_score_closed_keys_v1(p_payload, array['version','target'])
     or private.atomic_score_int_v1(p_payload -> 'version') <> 1
     or not private.atomic_score_closed_keys_v1(p_payload -> 'target', array['expected','next'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,expected}', array[
       'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id',
       'score_a','score_b','end_scores','status','actual_started_at'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,next}', array[
       'score_a','score_b','end_scores','status']) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  expected := p_payload #> '{target,expected}';
  next_state := p_payload #> '{target,next}';
  target_id := private.atomic_score_uuid_v1(expected -> 'id');
  expected_tournament_id := private.atomic_score_uuid_v1(expected -> 'tournament_id');
  expected_division_id := private.atomic_score_uuid_v1(expected -> 'division_id');
  expected_stage_id := private.atomic_score_uuid_v1(expected -> 'stage_id');
  expected_team_a := private.atomic_score_uuid_v1(expected -> 'team_a_id');
  expected_team_b := private.atomic_score_uuid_v1(expected -> 'team_b_id');
  expected_match_key := expected ->> 'match_key';
  if pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null' then expected_score_a := null;
  else expected_score_a := private.atomic_score_int_v1(expected -> 'score_a'); end if;
  if pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null' then expected_score_b := null;
  else expected_score_b := private.atomic_score_int_v1(expected -> 'score_b'); end if;
  expected_end_scores := case when pg_catalog.jsonb_typeof(expected -> 'end_scores') = 'null'
    then null else expected -> 'end_scores' end;
  next_score_a := private.atomic_score_int_v1(next_state -> 'score_a');
  next_score_b := private.atomic_score_int_v1(next_state -> 'score_b');
  next_end_scores := case when pg_catalog.jsonb_typeof(next_state -> 'end_scores') = 'null'
    then null else next_state -> 'end_scores' end;

  if target_id is null or expected_tournament_id is null or expected_tournament_id <> p_tournament_id
     or expected_division_id is null or expected_stage_id is null
     or expected_team_a is null or expected_team_b is null or expected_team_a = expected_team_b
     or pg_catalog.jsonb_typeof(expected -> 'match_key') <> 'string'
     or pg_catalog.length(expected_match_key) not between 1 and 128
     or next_score_a is null or next_score_b is null
     or pg_catalog.jsonb_typeof(expected -> 'status') <> 'string'
     or (expected ->> 'status') not in ('pending','playing','done')
     or pg_catalog.jsonb_typeof(next_state -> 'status') <> 'string'
     or (next_state ->> 'status') not in ('playing','done')
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_a') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_a') = 'number' and expected_score_a is not null)
     )
     or not (
       pg_catalog.jsonb_typeof(expected -> 'score_b') = 'null'
       or (pg_catalog.jsonb_typeof(expected -> 'score_b') = 'number' and expected_score_b is not null)
     )
     or pg_catalog.jsonb_typeof(expected -> 'end_scores') not in ('null','array')
     or pg_catalog.jsonb_typeof(next_state -> 'end_scores') not in ('null','array') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if coalesce(pg_catalog.jsonb_typeof(expected -> 'actual_started_at'),'') not in ('null','string') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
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
  expected_status := (expected ->> 'status')::public.match_status;
  next_status := (next_state ->> 'status')::public.match_status;

  -- Owner-before-lock avoids turning another tenant's UUID into a wait handle.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_transaction_state');
  end if;
  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  locked_revision := revision;
  if locked_revision >= 9007199254740991 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','version_exhausted');
  end if;

  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_published'
    );
  end if;

  select * into target from public.matches
  where id = target_id and tournament_id = p_tournament_id
    and division_id = expected_division_id and stage_id = expected_stage_id
    and match_key = expected_match_key and team_a_id = expected_team_a and team_b_id = expected_team_b
    and score_a is not distinct from expected_score_a and score_b is not distinct from expected_score_b
    and end_scores is not distinct from expected_end_scores and status = expected_status
    and actual_started_at is not distinct from expected_started_at;
  if not found
     or target.division_id is distinct from expected_division_id
     or target.stage_id is distinct from expected_stage_id
     or target.match_key is distinct from expected_match_key
     or target.team_a_id is distinct from expected_team_a
     or target.team_b_id is distinct from expected_team_b
     or target.score_a is distinct from expected_score_a
     or target.score_b is distinct from expected_score_b
     or target.end_scores is distinct from expected_end_scores
     or target.status is distinct from expected_status
     or target.actual_started_at is distinct from expected_started_at then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;

  select * into stage_row from public.stages
  where id = target.stage_id and tournament_id = p_tournament_id
    and division_id = target.division_id;
  if not found then return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target'); end if;
  mode := stage_row.config #>> '{time,mode}';
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  -- The stored expected state must itself be a closed state.  Pending is the
  -- only state allowed to carry no score; playing/done carry both totals.
  if expected_status = 'pending' then
    if expected_score_a is not null or expected_score_b is not null or expected_end_scores is not null then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
  elsif not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, expected_score_a, expected_score_b,
    expected_end_scores, expected_status, expected_status = 'playing'
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  allow_reopen := expected_status = 'done' and next_status = 'playing'
    and next_score_a is not distinct from expected_score_a
    and next_score_b is not distinct from expected_score_b
    and next_end_scores is not distinct from expected_end_scores;
  if expected_status = 'done' and next_status = 'playing' and not allow_reopen then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if not private.atomic_score_state_valid_v1(
    mode, points_to_win, ends_limit, next_score_a, next_score_b,
    next_end_scores, next_status, allow_reopen
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if next_score_a is not distinct from expected_score_a
     and next_score_b is not distinct from expected_score_b
     and next_end_scores is not distinct from expected_end_scores
     and next_status is not distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','no_change');
  end if;

  resolution := private.atomic_score_resolve_v1(
    target.stage_id, target.id, next_score_a, next_score_b, next_end_scores, next_status
  );
  if resolution -> 'ok' is distinct from 'true'::jsonb then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code',
      case when resolution->>'code' in ('advancement_tie','advancement_incomplete') then resolution->>'code' else 'unsupported_graph' end);
  end if;
  select coalesce(pg_catalog.jsonb_agg(value order by value ->> 'stage_id', value ->> 'match_key'), '[]'::jsonb)
  into changed from pg_catalog.jsonb_array_elements(resolution -> 'rows') as item(value)
  where private.atomic_score_uuid_v1(value -> 'match_id') <> target.id
    and ((value -> 'old_a') is distinct from (value -> 'new_a')
      or (value -> 'old_b') is distinct from (value -> 'new_b')
      or value -> 'blocked' = 'true'::jsonb);
  if pg_catalog.jsonb_array_length(changed) > private.schedule_match_limit_v1() then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph');
  end if;

  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('stage_id', value ->> 'stage_id', 'match_key', value ->> 'match_key')
    order by value ->> 'stage_id', value ->> 'match_key'), '[]'::jsonb)
  into blocked
  from (select distinct value->>'stage_id' as stage_id,value->>'match_key' as match_key,value->>'match_id' as match_id from pg_catalog.jsonb_array_elements(changed) as item(value)) refs
  cross join lateral (select pg_catalog.jsonb_build_object('stage_id',refs.stage_id,'match_key',refs.match_key,'match_id',refs.match_id) as value) item
  join public.matches as match on match.id = private.atomic_score_uuid_v1(value -> 'match_id')
  where match.score_a is not null or match.score_b is not null
     or match.end_scores is not null or match.status <> 'pending' or match.actual_started_at is not null;
  if pg_catalog.jsonb_array_length(blocked) > 0 then
    return pg_catalog.jsonb_build_object(
      'version',1,'ok',false,'code','blocked_dependency',
      'blocked',(select pg_catalog.jsonb_agg(value) from (
        select value from pg_catalog.jsonb_array_elements(blocked) as item(value) limit 8
      ) as bounded));
  end if;

  -- First DML.  Every rejection above this line leaves revision unchanged.
  update public.matches as match set
    score_a = next_score_a, score_b = next_score_b,
    end_scores = next_end_scores, status = next_status
  where match.id = target.id and match.tournament_id = p_tournament_id
    and match.division_id is not distinct from target.division_id
    and match.stage_id is not distinct from target.stage_id
    and match.match_key is not distinct from target.match_key
    and match.team_a_id is not distinct from target.team_a_id
    and match.team_b_id is not distinct from target.team_b_id
    and match.score_a is not distinct from target.score_a
    and match.score_b is not distinct from target.score_b
    and match.end_scores is not distinct from target.end_scores
    and match.status is not distinct from target.status
    and match.actual_started_at is not distinct from expected_started_at;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception using errcode='40001', message='atomic score target CAS failed'; end if;

  for update_row in select value from pg_catalog.jsonb_array_elements(changed) as item(value)
    order by value ->> 'stage_id', value ->> 'match_key', value ->> 'match_id'
  loop
    update public.matches as match set
      team_a_id = private.atomic_score_uuid_v1(update_row -> 'new_a'),
      team_b_id = private.atomic_score_uuid_v1(update_row -> 'new_b')
    where match.id = private.atomic_score_uuid_v1(update_row -> 'match_id')
      and match.tournament_id = p_tournament_id
      and match.stage_id = private.atomic_score_uuid_v1(update_row -> 'stage_id')
      and match.match_key = update_row ->> 'match_key'
      and match.team_a_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_a')
      and match.team_b_id is not distinct from private.atomic_score_uuid_v1(update_row -> 'old_b')
      and match.score_a is null and match.score_b is null
      and match.end_scores is null and match.status = 'pending' and match.actual_started_at is null;
    get diagnostics affected = row_count;
    if affected <> 1 then raise exception using errcode='40001', message='atomic score dependency CAS failed'; end if;
    updated_count := updated_count + 1;
  end loop;

  for entry_plan in select value from pg_catalog.jsonb_array_elements(resolution -> 'entries') loop
    delete from public.stage_entries where stage_id=(entry_plan->>'stage_id')::uuid and tournament_id=p_tournament_id;
    insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
      select p_tournament_id,target.division_id,(entry_plan->>'stage_id')::uuid,
        (e->>'team_id')::uuid,(e->>'group_no')::integer,(e->>'seed_in_stage')::integer
      from pg_catalog.jsonb_array_elements(entry_plan->'rows') e;
  end loop;
  for draw_plan in select value from pg_catalog.jsonb_array_elements(resolution -> 'draws') loop
    select coalesce(max(version),0)+1 into draw_version from public.stage_draws where stage_id=(draw_plan->>'stage_id')::uuid;
    update public.stage_draws set is_current=false where id=(draw_plan->>'id')::uuid and is_current;
    insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by)
      values(p_tournament_id,target.division_id,(draw_plan->>'stage_id')::uuid,draw_version,draw_plan->'snapshot',auth.uid());
    insert into public.stage_draw_audits(tournament_id,stage_id,stage_name,actor,reason,prev_version,next_version,prev_groups,next_groups)
      select p_tournament_id,d.stage_id,s.name,auth.uid(),'比分更正更新晉級隊伍',d.version,draw_version,d.snapshot,draw_plan->'snapshot'
      from public.stage_draws d join public.stages s on s.id=d.stage_id where d.id=(draw_plan->>'id')::uuid;
  end loop;

  select schedule_revision into revision from public.tournaments where id = p_tournament_id;
  if revision <> locked_revision + 1 then
    raise exception using errcode='40001', message='atomic score revision invariant failed';
  end if;
  if not exists (
    select 1 from public.matches as match where match.id = target.id
      and match.score_a is not distinct from next_score_a
      and match.score_b is not distinct from next_score_b
      and match.end_scores is not distinct from next_end_scores
      and match.status is not distinct from next_status
  ) then raise exception using errcode='40001', message='atomic score poststate failed'; end if;

  return pg_catalog.jsonb_build_object(
    'version',1,'ok',true,'code','applied','revision',revision,
    'updated_match_count',updated_count);
end;
$$;

create function public.set_match_start_v2(
  p_tournament_id uuid,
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
  locked_revision bigint;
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
  if p_payload is null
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
  locked_revision := revision;
  if locked_revision >= 9007199254740991 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','version_exhausted');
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
    and match.stage_id = expected_stage_id and match.match_key = expected_match_key
    and match.team_a_id is not distinct from expected_team_a and match.team_b_id is not distinct from expected_team_b
    and match.score_a is not distinct from expected_score_a and match.score_b is not distinct from expected_score_b
    and match.end_scores is not distinct from expected_end_scores and match.status = expected_status
    and match.actual_started_at is not distinct from expected_started_at;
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
  if revision is distinct from locked_revision + 1 then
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

revoke all on function public.correct_match_score_v2(uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.correct_match_score_v2(uuid,jsonb) to authenticated;
revoke all on function public.set_match_start_v2(uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.set_match_start_v2(uuid,jsonb) to authenticated;

create function public.update_stage_v1(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid,
  p_expected_revision bigint, p_name text, p_format text, p_config jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  locked_revision bigint;
  revision bigint;
  marker text;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as t where t.id = p_tournament_id and t.owner_id = (select auth.uid())
  ) then return pg_catalog.jsonb_build_object('ok',false,'code','not_owner'); end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_owner');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers',true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_transaction_state');
  end if;
  select t.schedule_revision into locked_revision from public.tournaments as t where t.id = p_tournament_id;
  if p_expected_revision is null or p_expected_revision <> locked_revision then
    return pg_catalog.jsonb_build_object('ok',false,'code','stale_revision');
  end if;
  if locked_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok',false,'code','version_exhausted');
  end if;
  if not exists (select 1 from public.divisions as d where d.id = p_division_id and d.tournament_id = p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','wrong_division');
  end if;
  if not exists (select 1 from public.stages as s where s.id = p_stage_id and s.tournament_id = p_tournament_id and s.division_id = p_division_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_found');
  end if;
  if p_name is null or pg_catalog.char_length(pg_catalog.btrim(p_name)) not between 1 and 80
     or p_format is null or not exists (select 1 from pg_catalog.pg_enum as e where e.enumtypid = 'public.stage_format'::pg_catalog.regtype and e.enumlabel = p_format)
     or p_config is null or pg_catalog.jsonb_typeof(p_config) <> 'object' or pg_catalog.octet_length(p_config::text) > 65536 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  update public.stages as s set name = pg_catalog.btrim(p_name), format = p_format::public.stage_format, config = p_config
  where s.id = p_stage_id and s.tournament_id = p_tournament_id and s.division_id = p_division_id;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from locked_revision + 1 then
    raise exception using errcode = '40001', message = 'update_stage_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok',true,'revision',revision);
end;
$$;
revoke all on function public.update_stage_v1(uuid,uuid,uuid,bigint,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.update_stage_v1(uuid,uuid,uuid,bigint,text,text,jsonb) to authenticated;

create function public.delete_stage_v1(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid,
  p_expected_revision bigint, p_clear_draw_stage_ids uuid[]
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  locked_revision bigint;
  revision bigint;
  marker text;
  ordered_ids uuid[];
  final_ids uuid[];
  required_clears uuid[];
  supplied_clears uuid[];
  moving_index integer;
  neighbor_index integer;
  moving_order integer;
  neighbor_order integer;
  max_order integer;
  item record;
  ordinal integer := 0;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as t where t.id=p_tournament_id and t.owner_id=(select auth.uid())
  ) then return pg_catalog.jsonb_build_object('ok',false,'code','not_owner'); end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_owner');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers',true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_transaction_state');
  end if;
  select t.schedule_revision into locked_revision from public.tournaments as t where t.id=p_tournament_id;
  if p_expected_revision is null or p_expected_revision <> locked_revision then
    return pg_catalog.jsonb_build_object('ok',false,'code','stale_revision');
  end if;
  if locked_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok',false,'code','version_exhausted');
  end if;
  if not exists (select 1 from public.divisions as d where d.id=p_division_id and d.tournament_id=p_tournament_id)
     or not exists (select 1 from public.stages as s where s.id=p_stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','wrong_division');
  end if;
  if p_clear_draw_stage_ids is null or pg_catalog.cardinality(p_clear_draw_stage_ids)>64
     or exists (select 1 from pg_catalog.unnest(p_clear_draw_stage_ids) as id where id is null)
     or (select pg_catalog.count(distinct id) from pg_catalog.unnest(p_clear_draw_stage_ids) as id) <> pg_catalog.cardinality(p_clear_draw_stage_ids) then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  if exists (select 1 from pg_catalog.unnest(p_clear_draw_stage_ids) as requested(stage_id) where not exists (
    select 1 from public.stages as s where s.id=requested.stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id
  )) then return pg_catalog.jsonb_build_object('ok',false,'code','wrong_division'); end if;
  if exists (select 1 from public.tournaments as t where t.id=p_tournament_id and (t.is_public or t.published_at is not null)) then
    return pg_catalog.jsonb_build_object('ok',false,'code','tournament_published');
  end if;
  if exists (select 1 from public.matches as m where m.tournament_id=p_tournament_id and m.division_id=p_division_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','existing_matches');
  end if;
  select pg_catalog.array_agg(s.id order by s.stage_order),pg_catalog.max(s.stage_order)
  into ordered_ids,max_order from public.stages as s where s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  moving_index := pg_catalog.array_position(ordered_ids,p_stage_id);
  final_ids := pg_catalog.array_remove(ordered_ids,p_stage_id);
  select coalesce(pg_catalog.array_agg(d.stage_id order by d.stage_id),'{}'::uuid[]) into required_clears
  from public.stage_draws as d where d.tournament_id=p_tournament_id and d.division_id=p_division_id
    and d.is_current and d.stage_id is distinct from final_ids[1];
  select coalesce(pg_catalog.array_agg(id order by id),'{}'::uuid[]) into supplied_clears from pg_catalog.unnest(p_clear_draw_stage_ids) as id;
  if required_clears <> supplied_clears then
    return pg_catalog.jsonb_build_object('ok',false,'code','draw_clear_required');
  end if;
  with invalidated as (
    update public.stage_draws as d set is_current=false from public.stages as s
    where d.stage_id=any(required_clears) and d.tournament_id=p_tournament_id and d.division_id=p_division_id and d.is_current
      and s.id=d.stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id
    returning d.stage_id,d.tournament_id,d.version,d.snapshot,s.name
  )
  insert into public.stage_draw_audits(stage_id,tournament_id,stage_name,actor,reason,prev_version,next_version,prev_groups,next_groups)
  select i.stage_id,i.tournament_id,i.name,(select auth.uid()),'賽制頁刪除階段清除抽籤',i.version,null,private.stage_draw_output_v1(i.snapshot),null from invalidated as i;
  delete from public.stages as s where s.id=p_stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  -- Normalize gaps in ascending order, after the three-step swap (or deletion).
  for item in select s.id,s.stage_order from public.stages as s
    where s.tournament_id=p_tournament_id and s.division_id=p_division_id order by s.stage_order
  loop
    ordinal := ordinal+1;
    if item.stage_order <> ordinal then
      update public.stages as s set stage_order=ordinal
      where s.id=item.id and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
    end if;
  end loop;
  set constraints public.stages_draw_first_stage_guard immediate;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from locked_revision+1 then
    raise exception using errcode='40001',message='delete_stage_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok',true,'revision',revision);
end;
$$;
revoke all on function public.delete_stage_v1(uuid,uuid,uuid,bigint,uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.delete_stage_v1(uuid,uuid,uuid,bigint,uuid[]) to authenticated;

create function public.move_stage_v1(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid, p_direction text,
  p_expected_revision bigint, p_clear_draw_stage_ids uuid[]
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  locked_revision bigint;
  revision bigint;
  marker text;
  ordered_ids uuid[];
  final_ids uuid[];
  required_clears uuid[];
  supplied_clears uuid[];
  moving_index integer;
  neighbor_index integer;
  moving_order integer;
  neighbor_order integer;
  max_order integer;
  item record;
  ordinal integer := 0;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as t where t.id=p_tournament_id and t.owner_id=(select auth.uid())
  ) then return pg_catalog.jsonb_build_object('ok',false,'code','not_owner'); end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_owner');
  end if;
  marker := pg_catalog.current_setting('private.schedule_revision_markers',true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_transaction_state');
  end if;
  select t.schedule_revision into locked_revision from public.tournaments as t where t.id=p_tournament_id;
  if p_expected_revision is null or p_expected_revision <> locked_revision then
    return pg_catalog.jsonb_build_object('ok',false,'code','stale_revision');
  end if;
  if locked_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok',false,'code','version_exhausted');
  end if;
  if not exists (select 1 from public.divisions as d where d.id=p_division_id and d.tournament_id=p_tournament_id)
     or not exists (select 1 from public.stages as s where s.id=p_stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','wrong_division');
  end if;
  if p_clear_draw_stage_ids is null or pg_catalog.cardinality(p_clear_draw_stage_ids)>64
     or exists (select 1 from pg_catalog.unnest(p_clear_draw_stage_ids) as id where id is null)
     or (select pg_catalog.count(distinct id) from pg_catalog.unnest(p_clear_draw_stage_ids) as id) <> pg_catalog.cardinality(p_clear_draw_stage_ids) then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  if exists (select 1 from pg_catalog.unnest(p_clear_draw_stage_ids) as requested(stage_id) where not exists (
    select 1 from public.stages as s where s.id=requested.stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id
  )) then return pg_catalog.jsonb_build_object('ok',false,'code','wrong_division'); end if;
  if exists (select 1 from public.tournaments as t where t.id=p_tournament_id and (t.is_public or t.published_at is not null)) then
    return pg_catalog.jsonb_build_object('ok',false,'code','tournament_published');
  end if;
  if exists (select 1 from public.matches as m where m.tournament_id=p_tournament_id and m.division_id=p_division_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','existing_matches');
  end if;
  select pg_catalog.array_agg(s.id order by s.stage_order),pg_catalog.max(s.stage_order)
  into ordered_ids,max_order from public.stages as s where s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  moving_index := pg_catalog.array_position(ordered_ids,p_stage_id);
  if p_direction is null or p_direction not in ('up','down') then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  neighbor_index := moving_index + case when p_direction='up' then -1 else 1 end;
  if neighbor_index < 1 or neighbor_index > pg_catalog.cardinality(ordered_ids) then
    return pg_catalog.jsonb_build_object('ok',false,'code','stage_at_edge');
  end if;
  if max_order > 1073741815 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  final_ids := ordered_ids;
  final_ids[moving_index] := ordered_ids[neighbor_index];
  final_ids[neighbor_index] := p_stage_id;
  select coalesce(pg_catalog.array_agg(d.stage_id order by d.stage_id),'{}'::uuid[]) into required_clears
  from public.stage_draws as d where d.tournament_id=p_tournament_id and d.division_id=p_division_id
    and d.is_current and d.stage_id is distinct from final_ids[1];
  select coalesce(pg_catalog.array_agg(id order by id),'{}'::uuid[]) into supplied_clears from pg_catalog.unnest(p_clear_draw_stage_ids) as id;
  if required_clears <> supplied_clears then
    return pg_catalog.jsonb_build_object('ok',false,'code','draw_clear_required');
  end if;
  with invalidated as (
    update public.stage_draws as d set is_current=false from public.stages as s
    where d.stage_id=any(required_clears) and d.tournament_id=p_tournament_id and d.division_id=p_division_id and d.is_current
      and s.id=d.stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id
    returning d.stage_id,d.tournament_id,d.version,d.snapshot,s.name
  )
  insert into public.stage_draw_audits(stage_id,tournament_id,stage_name,actor,reason,prev_version,next_version,prev_groups,next_groups)
  select i.stage_id,i.tournament_id,i.name,(select auth.uid()),'賽制頁移動階段清除抽籤',i.version,null,private.stage_draw_output_v1(i.snapshot),null from invalidated as i;
  select s.stage_order into moving_order from public.stages as s
    where s.id=p_stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  select s.stage_order into neighbor_order from public.stages as s
    where s.id=ordered_ids[neighbor_index] and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  update public.stages as s set stage_order=max_order+1
    where s.id=p_stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  update public.stages as s set stage_order=moving_order
    where s.id=ordered_ids[neighbor_index] and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  update public.stages as s set stage_order=neighbor_order
    where s.id=p_stage_id and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
  -- Normalize gaps in ascending order, after the three-step swap (or deletion).
  for item in select s.id,s.stage_order from public.stages as s
    where s.tournament_id=p_tournament_id and s.division_id=p_division_id order by s.stage_order
  loop
    ordinal := ordinal+1;
    if item.stage_order <> ordinal then
      update public.stages as s set stage_order=ordinal
      where s.id=item.id and s.tournament_id=p_tournament_id and s.division_id=p_division_id;
    end if;
  end loop;
  set constraints public.stages_draw_first_stage_guard immediate;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from locked_revision+1 then
    raise exception using errcode='40001',message='move_stage_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok',true,'revision',revision);
end;
$$;
revoke all on function public.move_stage_v1(uuid,uuid,uuid,text,bigint,uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.move_stage_v1(uuid,uuid,uuid,text,bigint,uuid[]) to authenticated;
