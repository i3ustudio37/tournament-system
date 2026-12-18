-- M36: owner-only, same-stage rollback correction. Existing objects unchanged.
set lock_timeout = '5s';
create table public.match_score_voids (
 id uuid primary key default gen_random_uuid(),
 tournament_id uuid not null references public.tournaments(id) on delete cascade,
 division_id uuid not null, stage_id uuid not null, match_id uuid not null,
 match_key text not null, match_no integer, batch_id uuid not null, cause_match_id uuid not null,
 team_a_id uuid, team_b_id uuid, team_a_name text, team_b_name text,
 score_a integer, score_b integer, end_scores jsonb, prev_status public.match_status not null,
 court_no integer, actual_started_at timestamptz,
 voided_at timestamptz not null default now(), voided_by uuid not null
);
create index match_score_voids_tournament_idx on public.match_score_voids(tournament_id,voided_at desc);
create index match_score_voids_batch_idx on public.match_score_voids(batch_id);
alter table public.match_score_voids enable row level security;
create policy match_score_voids_owner_select on public.match_score_voids
 for select to authenticated using(private.owns_tournament(tournament_id));
revoke all on public.match_score_voids from public,anon,authenticated,service_role;
grant select on public.match_score_voids to authenticated;

-- The existing planner discards an outcome whenever the recomputed participants
-- differ from its stored participants. Thus its topological pass already models
-- every changed played row as void, propagating null outcomes to all descendants.
-- No speculative UPDATE, trigger suppression, or replacement resolver is needed.
create function private.rollback_correction_plan_v1(
 p_tournament_id uuid,p_stage_id uuid,p_target_id uuid,p_a integer,p_b integer,p_ends jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 plan jsonb; graph jsonb; changed jsonb := '[]'; voids jsonb := '[]'; moved jsonb := '[]';
 stage_matches public.matches[]; r jsonb; match_row public.matches%rowtype; source jsonb; slot text;
 next_slots jsonb; next_slot jsonb; new_team jsonb; old_team jsonb;
 void_ids uuid[]; source_match public.matches%rowtype;
 depths jsonb := '{}'; depth integer; parent_depth integer; sides jsonb;
begin
 plan := private.atomic_score_stage_plan_v1(p_stage_id,p_target_id,p_a,p_b,p_ends,'done','{}',true);
 if plan->'ok' is distinct from 'true'::jsonb then
  return jsonb_build_object('ok',false,'code','unsupported_graph');
 end if;
 select array_agg(m order by m.match_key,m.id) into stage_matches
 from public.matches m where m.tournament_id=p_tournament_id and m.stage_id=p_stage_id;
 graph := private.atomic_score_graph_rows_v1(p_stage_id,stage_matches);
 select coalesce(jsonb_agg(value||jsonb_build_object('expected',to_jsonb(m)) order by ord),'[]') into changed
 from jsonb_array_elements(plan->'rows') with ordinality item(value,ord)
 join public.matches m on m.id=(value->>'match_id')::uuid and m.tournament_id=p_tournament_id
 where (value->>'match_id')::uuid<>p_target_id
 and (value->'old_a' is distinct from value->'new_a' or value->'old_b' is distinct from value->'new_b');
 if jsonb_array_length(changed)>private.schedule_match_limit_v1() then
  return jsonb_build_object('ok',false,'code','unsupported_graph');
 end if;
 select coalesce(array_agg(m.id),array[]::uuid[]) into void_ids
 from public.matches m join jsonb_array_elements(changed) item on m.id=(item->>'match_id')::uuid
 where m.tournament_id=p_tournament_id and (m.status<>'pending' or m.score_a is not null
 or m.score_b is not null or m.end_scores is not null or m.actual_started_at is not null);
 if cardinality(void_ids)=0 then return jsonb_build_object('ok',false,'code','no_cascade'); end if;
 if exists(select 1 from public.stages s join public.stages n
  on n.tournament_id=s.tournament_id and n.division_id=s.division_id and n.stage_order=s.stage_order+1
  join public.stage_entries e on e.stage_id=n.id and e.tournament_id=p_tournament_id
  where s.id=p_stage_id and s.tournament_id=p_tournament_id and s.config->>'advanceCount' is not null) then
  return jsonb_build_object('ok',false,'code','blocked_next_stage');
 end if;
 -- changed retains the planner's topological order.
 for r in select value from jsonb_array_elements(changed) loop
  select * into strict match_row from public.matches where id=(r->>'match_id')::uuid and tournament_id=p_tournament_id;
  next_slots := '{}'; sides := '[]'; depth := 1;
  foreach slot in array array['a','b'] loop
   new_team := r->('new_'||slot); old_team := r->('old_'||slot);
   source := graph#>array['feeds',match_row.match_key,slot];
   if old_team is distinct from new_team then
    sides := sides||jsonb_build_array(slot);
    parent_depth := (depths->>(source->>'from'))::integer;
    if parent_depth is not null then depth := greatest(depth,parent_depth+1); end if;
   end if;
   if new_team is distinct from 'null'::jsonb then
    next_slot := jsonb_build_object('kind','team','team_id',new_team);
   elsif old_team is distinct from new_team then
    select * into source_match from public.matches where tournament_id=p_tournament_id
     and stage_id=p_stage_id and match_key=source->>'from' and id=any(void_ids);
    if not found or source->>'kind' not in ('winner','loser') then
     return jsonb_build_object('ok',false,'code','unsupported_cascade');
    end if;
    next_slot := jsonb_build_object('kind',source->>'kind'||'_of','match_no',source_match.match_no);
   else
    -- Unchanged null positions in moved rows are deliberately not inspected.
    next_slot := null;
   end if;
   next_slots := next_slots||jsonb_build_object('next_'||slot,next_slot);
  end loop;
  depths := depths||jsonb_build_object(match_row.match_key,depth);
  if match_row.id=any(void_ids) then
   if next_slots->'next_a'='null'::jsonb or next_slots->'next_b'='null'::jsonb then
    return jsonb_build_object('ok',false,'code','unsupported_cascade');
   end if;
   voids := voids||jsonb_build_array(jsonb_build_object('match_id',match_row.id,'match_key',match_row.match_key,
    'match_no',match_row.match_no,'team_a_id',match_row.team_a_id,'team_b_id',match_row.team_b_id,
    'score_a',match_row.score_a,'score_b',match_row.score_b,'status',match_row.status,'court_no',match_row.court_no,'depth',depth)||next_slots);
  else
   moved := moved||jsonb_build_array(jsonb_build_object('match_id',match_row.id,'match_key',match_row.match_key,
    'match_no',match_row.match_no,'changed',sides));
  end if;
 end loop;
 return jsonb_build_object('ok',true,'voids',voids,'moved',moved,'rows',changed);
end;
$$;
revoke all on function private.rollback_correction_plan_v1(uuid,uuid,uuid,integer,integer,jsonb) from public,anon,authenticated,service_role;
create function public.rollback_correct_match_score_v1(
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
  is_preview boolean;
  confirm_ids uuid[] := array[]::uuid[];
  confirm_item jsonb;
  confirm_id uuid;
  expected_revision bigint;
  cascade jsonb;
  batch uuid := gen_random_uuid();
  old_row public.matches%rowtype;
  void_ids uuid[];
  affected_ids uuid[];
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
  update_row jsonb;
  affected integer;
  allow_reopen boolean := false;
begin
  -- Validate all rollback fields before ownership checks or locks.
  if jsonb_typeof(p_payload) is distinct from 'object'
     or jsonb_typeof(p_payload->'preview') is distinct from 'boolean'
     or (p_payload ? 'confirm' and jsonb_typeof(p_payload->'confirm') is distinct from 'array') then
    return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  is_preview := (p_payload->>'preview')::boolean;
  if not is_preview and (not (p_payload ? 'confirm')
     or jsonb_typeof(p_payload->'expected_revision') is distinct from 'number'
     or (p_payload->>'expected_revision') !~ '^[0-9]+$'
     or (p_payload->>'expected_revision')::numeric > 9007199254740991) then
    return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if p_payload ? 'confirm' then
    if jsonb_array_length(p_payload->'confirm') > private.schedule_match_limit_v1() then
      return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    for confirm_item in select value from jsonb_array_elements(p_payload->'confirm') loop
      confirm_id := private.atomic_score_uuid_v1(confirm_item);
      if confirm_id is null or confirm_id=any(confirm_ids) then
        return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
      end if;
      confirm_ids := array_append(confirm_ids,confirm_id);
    end loop;
  end if;
  if not is_preview then expected_revision := (p_payload->>'expected_revision')::bigint; end if;
  if jsonb_typeof(p_payload->'target') is distinct from 'object'
     or jsonb_typeof(p_payload#>'{target,expected}') is distinct from 'object'
     or jsonb_typeof(p_payload#>'{target,next}') is distinct from 'object' then
    return jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  -- Cheap, non-blocking root validation.
  if p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or (not (p_payload ?& array['version','target','preview']) or exists(select 1 from jsonb_object_keys(p_payload) k where k<>all(array['version','target','preview','confirm','expected_revision'])))
     or private.atomic_score_int_v1(p_payload -> 'version') is distinct from 1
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
     or (next_state ->> 'status') <> 'done'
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

  if not is_preview and expected_revision<>locked_revision then
    select * into target from public.matches where id=target_id and tournament_id=p_tournament_id
      and stage_id=expected_stage_id and division_id=expected_division_id;
    cascade := case when found then private.rollback_correction_plan_v1(
      p_tournament_id,target.stage_id,target.id,next_score_a,next_score_b,next_end_scores) else null end;
    return jsonb_build_object('version',1,'ok',false,'code','stale_cascade','revision',locked_revision,
      'voids',coalesce(cascade->'voids','[]'::jsonb),'moved',coalesce(cascade->'moved','[]'::jsonb));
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
  elsif not private.atomic_score_state_valid_v2(
    mode, points_to_win, ends_limit, expected_score_a, expected_score_b,
    expected_end_scores, expected_status, expected_status = 'playing', private.stage_allows_draws_v1(stage_row.format::text, stage_row.config)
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
  if not private.atomic_score_state_valid_v2(
    mode, points_to_win, ends_limit, next_score_a, next_score_b,
    next_end_scores, next_status, allow_reopen, private.stage_allows_draws_v1(stage_row.format::text, stage_row.config)
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if next_score_a is not distinct from expected_score_a
     and next_score_b is not distinct from expected_score_b
     and next_end_scores is not distinct from expected_end_scores
     and next_status is not distinct from expected_status then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','no_change');
  end if;

  cascade := private.rollback_correction_plan_v1(p_tournament_id,target.stage_id,target.id,next_score_a,next_score_b,next_end_scores);
  if cascade->'ok' is distinct from 'true'::jsonb then
    return jsonb_build_object('version',1,'ok',false,'code',cascade->>'code');
  end if;
  select coalesce(array_agg((v->>'match_id')::uuid),array[]::uuid[]) into void_ids
    from jsonb_array_elements(cascade->'voids') v;
  if not is_preview and (expected_revision<>locked_revision
    or not (confirm_ids @> void_ids and void_ids @> confirm_ids)) then
    return jsonb_build_object('version',1,'ok',false,'code','stale_cascade','revision',locked_revision,
      'voids',cascade->'voids','moved',cascade->'moved');
  end if;
  if is_preview then
    return jsonb_build_object('version',1,'ok',true,'code','preview','revision',locked_revision,
      'voids',cascade->'voids','moved',cascade->'moved');
  end if;
  -- First DML. Every refusal above leaves the database unchanged.
  update public.matches m set score_a=next_score_a,score_b=next_score_b,end_scores=next_end_scores,status='done'
   where m.id=target.id and m.tournament_id=p_tournament_id
    and m.stage_id=target.stage_id and m.division_id=target.division_id and m.match_key=target.match_key
    and m.team_a_id is not distinct from target.team_a_id and m.team_b_id is not distinct from target.team_b_id
    and m.score_a is not distinct from target.score_a and m.score_b is not distinct from target.score_b
    and m.end_scores is not distinct from target.end_scores and m.status=target.status
    and m.actual_started_at is not distinct from target.actual_started_at;
  get diagnostics affected=row_count;
  if affected<>1 then raise exception using errcode='40001',message='rollback target CAS failed'; end if;
  affected_ids := array[target.id];
  for update_row in select value from jsonb_array_elements(cascade->'rows') loop
    old_row := jsonb_populate_record(null::public.matches,update_row->'expected');
    if old_row.id=any(void_ids) then
      insert into public.match_score_voids(tournament_id,division_id,stage_id,match_id,match_key,match_no,
       batch_id,cause_match_id,team_a_id,team_b_id,team_a_name,team_b_name,score_a,score_b,end_scores,
       prev_status,court_no,actual_started_at,voided_by)
      values(p_tournament_id,old_row.division_id,old_row.stage_id,old_row.id,old_row.match_key,old_row.match_no,
       batch,target.id,old_row.team_a_id,old_row.team_b_id,
       (select name from public.teams where id=old_row.team_a_id and tournament_id=p_tournament_id),
       (select name from public.teams where id=old_row.team_b_id and tournament_id=p_tournament_id),
       old_row.score_a,old_row.score_b,old_row.end_scores,old_row.status,old_row.court_no,old_row.actual_started_at,auth.uid());
    end if;
    update public.matches m set team_a_id=private.atomic_score_uuid_v1(update_row->'new_a'),
      team_b_id=private.atomic_score_uuid_v1(update_row->'new_b'),
      score_a=null,score_b=null,end_scores=null,status='pending',actual_started_at=null
    where m.id=old_row.id and m.tournament_id=p_tournament_id and m.stage_id=target.stage_id
      and m.division_id=old_row.division_id and m.match_key=old_row.match_key
      and m.team_a_id is not distinct from private.atomic_score_uuid_v1(update_row->'old_a')
      and m.team_b_id is not distinct from private.atomic_score_uuid_v1(update_row->'old_b')
      and m.score_a is not distinct from old_row.score_a and m.score_b is not distinct from old_row.score_b
      and m.end_scores is not distinct from old_row.end_scores and m.status=old_row.status
      and m.actual_started_at is not distinct from old_row.actual_started_at;
    get diagnostics affected=row_count;
    if affected<>1 then raise exception using errcode='40001',message='rollback dependency CAS failed'; end if;
    affected_ids := array_append(affected_ids,old_row.id);
  end loop;
  update public.push_outbox set sent_at=now(),last_error='cancelled',claim_token=null
    where tournament_id=p_tournament_id and match_id=any(affected_ids)
      and kind in ('match_result','match_started','match_advanced','match_changed')
      and claimed_at is null and sent_at is null;
  select schedule_revision into revision from public.tournaments where id=p_tournament_id;
  if revision<>locked_revision+1 then
    raise exception using errcode='40001',message='rollback revision invariant failed';
  end if;
  resolution := private.atomic_score_stage_plan_v1(target.stage_id,null,null,null,null,null,'{}',true);
  if resolution->'ok' is distinct from 'true'::jsonb or exists(
    select 1 from jsonb_array_elements(resolution->'rows') r
    join public.matches m on m.id=(r->>'match_id')::uuid and m.tournament_id=p_tournament_id
    where r->'new_a' is distinct from to_jsonb(m.team_a_id)
      and not (r->'new_a'='null'::jsonb and m.team_a_id is null)
      or r->'new_b' is distinct from to_jsonb(m.team_b_id)
      and not (r->'new_b'='null'::jsonb and m.team_b_id is null)
      or (m.status<>'pending' or m.score_a is not null or m.score_b is not null or m.end_scores is not null
        or m.actual_started_at is not null) and (m.team_a_id is null or m.team_b_id is null)
  ) then raise exception using errcode='40001',message='rollback graph invariant failed'; end if;
  return jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision,
    'voided_count',cardinality(void_ids),'updated_match_count',cardinality(affected_ids));
end;
$$;
alter function public.rollback_correct_match_score_v1(uuid,jsonb) owner to postgres;
alter function private.rollback_correction_plan_v1(uuid,uuid,uuid,integer,integer,jsonb) owner to postgres;
revoke all on function public.rollback_correct_match_score_v1(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rollback_correct_match_score_v1(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
