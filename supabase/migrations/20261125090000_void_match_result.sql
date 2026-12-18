-- M47: owner-only "cancel one finished elimination result" (plan U1,
-- docs/result-unwind-plan.md §3.2). Adds one public RPC and one private
-- helper. No existing function, table, policy or grant is changed.
set lock_timeout = '5s';

-- Dependants of one result, derived with the existing stage planner
-- (private.atomic_score_stage_plan_v1, the same graph derivation that
-- private.rollback_correction_plan_v1 uses). The target is modelled as
-- pending with no score, so every slot it fed, directly or through a bye,
-- comes back as a changed row. Nothing is written here.
create function private.void_match_result_plan_v1(
 p_tournament_id uuid,p_stage_id uuid,p_target_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 plan jsonb; changed jsonb; blocked jsonb; blocked_count integer;
begin
 plan := private.atomic_score_stage_plan_v1(p_stage_id,p_target_id,null,null,null,'pending','{}',true);
 if plan->'ok' is distinct from 'true'::jsonb then
  return jsonb_build_object('ok',false,'code','unsupported_graph');
 end if;
 -- Planner order is topological; it is kept for the writes below.
 select coalesce(jsonb_agg(value||jsonb_build_object('expected',to_jsonb(m)) order by ord),'[]') into changed
 from jsonb_array_elements(plan->'rows') with ordinality item(value,ord)
 join public.matches m on m.id=(value->>'match_id')::uuid
  and m.tournament_id=p_tournament_id and m.stage_id=p_stage_id
 where (value->>'match_id')::uuid<>p_target_id
  and (value->'old_a' is distinct from value->'new_a' or value->'old_b' is distinct from value->'new_b');
 if jsonb_array_length(changed)>private.schedule_match_limit_v1() then
  return jsonb_build_object('ok',false,'code','unsupported_graph');
 end if;
 -- A dependant that has started or carries any score must be cancelled
 -- first. Deepest first, so the first entry can always be cancelled next.
 select count(*)::integer,
  coalesce(jsonb_agg(jsonb_build_object('match_id',x.id,'match_no',x.match_no,'stage_id',x.stage_id) order by x.ord desc)
   filter (where x.rank<=8),'[]')
 into blocked_count,blocked
 from (
  select m.id,m.match_no,m.stage_id,item.ord,row_number() over(order by item.ord desc) rank
  from jsonb_array_elements(changed) with ordinality item(value,ord)
  join public.matches m on m.id=(item.value->>'match_id')::uuid
   and m.tournament_id=p_tournament_id and m.stage_id=p_stage_id
  where m.status<>'pending' or m.score_a is not null or m.score_b is not null
   or m.end_scores is not null or m.actual_started_at is not null
 ) x;
 return jsonb_build_object('ok',true,'rows',changed,'blocked',blocked,'blocked_count',blocked_count);
end;
$$;
alter function private.void_match_result_plan_v1(uuid,uuid,uuid) owner to postgres;
revoke all on function private.void_match_result_plan_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.void_match_result_v1(
  p_tournament_id uuid,
  p_match_id uuid,
  p_expected jsonb,
  p_revision bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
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
  revision bigint;
  locked_revision bigint;
  marker text;
  plan jsonb;
  update_row jsonb;
  old_row public.matches%rowtype;
  affected integer;
  affected_ids uuid[];
  resolution jsonb;
  batch uuid := gen_random_uuid();
begin
  -- Cheap, non-blocking validation before ownership checks or locks.
  if p_tournament_id is null or p_match_id is null
     or p_revision is null or p_revision < 0 or p_revision > 9007199254740991
     or p_expected is null
     or pg_catalog.octet_length(p_expected::text) > 65536
     or not private.atomic_score_closed_keys_v1(p_expected, array[
       'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id',
       'score_a','score_b','end_scores','status','actual_started_at']) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  target_id := private.atomic_score_uuid_v1(p_expected -> 'id');
  expected_tournament_id := private.atomic_score_uuid_v1(p_expected -> 'tournament_id');
  expected_division_id := private.atomic_score_uuid_v1(p_expected -> 'division_id');
  expected_stage_id := private.atomic_score_uuid_v1(p_expected -> 'stage_id');
  expected_team_a := private.atomic_score_uuid_v1(p_expected -> 'team_a_id');
  expected_team_b := private.atomic_score_uuid_v1(p_expected -> 'team_b_id');
  expected_match_key := p_expected ->> 'match_key';
  if pg_catalog.jsonb_typeof(p_expected -> 'score_a') = 'null' then expected_score_a := null;
  else expected_score_a := private.atomic_score_int_v1(p_expected -> 'score_a'); end if;
  if pg_catalog.jsonb_typeof(p_expected -> 'score_b') = 'null' then expected_score_b := null;
  else expected_score_b := private.atomic_score_int_v1(p_expected -> 'score_b'); end if;
  expected_end_scores := case when pg_catalog.jsonb_typeof(p_expected -> 'end_scores') = 'null'
    then null else p_expected -> 'end_scores' end;

  if target_id is null or target_id <> p_match_id
     or expected_tournament_id is null or expected_tournament_id <> p_tournament_id
     or expected_division_id is null or expected_stage_id is null
     -- A bye row carries one team; it is answered with not_done, not here.
     or not (pg_catalog.jsonb_typeof(p_expected -> 'team_a_id') = 'null' or expected_team_a is not null)
     or not (pg_catalog.jsonb_typeof(p_expected -> 'team_b_id') = 'null' or expected_team_b is not null)
     or pg_catalog.jsonb_typeof(p_expected -> 'match_key') <> 'string'
     or pg_catalog.length(expected_match_key) not between 1 and 128
     or pg_catalog.jsonb_typeof(p_expected -> 'status') <> 'string'
     or (p_expected ->> 'status') not in ('pending','playing','done')
     or not (pg_catalog.jsonb_typeof(p_expected -> 'score_a') = 'null' or expected_score_a is not null)
     or not (pg_catalog.jsonb_typeof(p_expected -> 'score_b') = 'null' or expected_score_b is not null)
     or pg_catalog.jsonb_typeof(p_expected -> 'end_scores') not in ('null','array')
     or pg_catalog.jsonb_typeof(p_expected -> 'actual_started_at') not in ('null','string') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;
  if pg_catalog.jsonb_typeof(p_expected -> 'actual_started_at') = 'string' then
    -- An ISO instant only, never a relative token or a zone-dependent date.
    if (p_expected ->> 'actual_started_at') !~
       '^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$' then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end if;
    begin
      expected_started_at := (p_expected ->> 'actual_started_at')::timestamptz;
    exception when data_exception then
      return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
    end;
  end if;
  expected_status := (p_expected ->> 'status')::public.match_status;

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

  -- Every condition below is read from rows seen under the tournament lock.
  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_published');
  end if;
  if p_revision <> locked_revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision','revision',locked_revision);
  end if;

  select * into target from public.matches
  where id = target_id and tournament_id = p_tournament_id
    and division_id = expected_division_id and stage_id = expected_stage_id
    and match_key = expected_match_key
    and team_a_id is not distinct from expected_team_a and team_b_id is not distinct from expected_team_b
    and score_a is not distinct from expected_score_a and score_b is not distinct from expected_score_b
    and end_scores is not distinct from expected_end_scores and status = expected_status
    and actual_started_at is not distinct from expected_started_at;
  if not found then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;
  select * into stage_row from public.stages
  where id = target.stage_id and tournament_id = p_tournament_id and division_id = target.division_id;
  if not found then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_target');
  end if;

  if target.status <> 'done' or target.team_a_id is null or target.team_b_id is null then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_done');
  end if;
  if stage_row.format::text not in ('single_elim','double_elim','group_double_elim') then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_format');
  end if;
  -- The withdrawal sweep would re-forfeit an unplayed row with a withdrawn team.
  if exists (
    select 1 from public.team_withdrawals as withdrawal
    where withdrawal.tournament_id = p_tournament_id
      and withdrawal.team_id in (target.team_a_id, target.team_b_id)
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','team_withdrawn');
  end if;
  -- Checked before dependants: once any later stage of this division holds
  -- entries or a current advancement draw, nothing in this stage can be
  -- cancelled, so listing same-stage matches would only send the owner to
  -- matches that are refused for the same reason.
  if exists (
    select 1 from public.stages as later
    where later.tournament_id = p_tournament_id and later.division_id = stage_row.division_id
      and later.stage_order > stage_row.stage_order
      and (exists (
        select 1 from public.stage_entries as entry
        where entry.tournament_id = p_tournament_id and entry.stage_id = later.id
      ) or exists (
        select 1 from public.stage_draws as draw
        where draw.tournament_id = p_tournament_id and draw.stage_id = later.id
          and draw.is_current and draw.snapshot ->> 'kind' = 'advancement'
      ))
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','advancement_submitted');
  end if;

  plan := private.void_match_result_plan_v1(p_tournament_id, target.stage_id, target.id);
  if plan -> 'ok' is distinct from 'true'::jsonb then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code',plan->>'code');
  end if;
  if (plan ->> 'blocked_count')::integer > 0 then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','blocked_dependency',
      'blocked',plan->'blocked','truncated',(plan ->> 'blocked_count')::integer > 8);
  end if;

  -- First DML. Every refusal above leaves the database unchanged.
  -- The audit row precedes the target update, so the existing operation-log
  -- triggers record exactly one `void` and no `correct` for this match.
  insert into public.match_score_voids(tournament_id,division_id,stage_id,match_id,match_key,match_no,
   batch_id,cause_match_id,team_a_id,team_b_id,team_a_name,team_b_name,score_a,score_b,end_scores,
   prev_status,court_no,actual_started_at,voided_by)
  values(p_tournament_id,target.division_id,target.stage_id,target.id,target.match_key,target.match_no,
   batch,target.id,target.team_a_id,target.team_b_id,
   (select name from public.teams where id=target.team_a_id and tournament_id=p_tournament_id),
   (select name from public.teams where id=target.team_b_id and tournament_id=p_tournament_id),
   target.score_a,target.score_b,target.end_scores,target.status,target.court_no,target.actual_started_at,auth.uid());

  update public.matches m set score_a=null,score_b=null,end_scores=null,status='pending',actual_started_at=null
   where m.id=target.id and m.tournament_id=p_tournament_id
    and m.stage_id=target.stage_id and m.division_id=target.division_id and m.match_key=target.match_key
    and m.team_a_id is not distinct from target.team_a_id and m.team_b_id is not distinct from target.team_b_id
    and m.score_a is not distinct from target.score_a and m.score_b is not distinct from target.score_b
    and m.end_scores is not distinct from target.end_scores and m.status=target.status
    and m.actual_started_at is not distinct from target.actual_started_at;
  get diagnostics affected=row_count;
  if affected<>1 then raise exception using errcode='40001',message='void target CAS failed'; end if;
  affected_ids := array[target.id];

  -- Dependants are clean pending rows (checked above); only their slots move.
  for update_row in select value from jsonb_array_elements(plan->'rows') loop
    old_row := jsonb_populate_record(null::public.matches,update_row->'expected');
    update public.matches m set team_a_id=private.atomic_score_uuid_v1(update_row->'new_a'),
      team_b_id=private.atomic_score_uuid_v1(update_row->'new_b')
    where m.id=old_row.id and m.tournament_id=p_tournament_id and m.stage_id=target.stage_id
      and m.division_id=old_row.division_id and m.match_key=old_row.match_key
      and m.team_a_id is not distinct from private.atomic_score_uuid_v1(update_row->'old_a')
      and m.team_b_id is not distinct from private.atomic_score_uuid_v1(update_row->'old_b')
      and m.score_a is null and m.score_b is null and m.end_scores is null
      and m.status='pending' and m.actual_started_at is null;
    get diagnostics affected=row_count;
    if affected<>1 then raise exception using errcode='40001',message='void dependency CAS failed'; end if;
    affected_ids := array_append(affected_ids,old_row.id);
  end loop;

  update public.push_outbox set sent_at=now(),last_error='cancelled',claim_token=null
    where tournament_id=p_tournament_id and match_id=any(affected_ids)
      and kind in ('match_result','match_started','match_advanced','match_changed')
      and claimed_at is null and sent_at is null;

  select schedule_revision into revision from public.tournaments where id=p_tournament_id;
  if revision<>locked_revision+1 then
    raise exception using errcode='40001',message='void revision invariant failed';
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
  ) then raise exception using errcode='40001',message='void graph invariant failed'; end if;

  return pg_catalog.jsonb_build_object('version',1,'ok',true,'code','applied','revision',revision,
    'cleared_count',cardinality(affected_ids)-1);
end;
$$;
alter function public.void_match_result_v1(uuid,uuid,jsonb,bigint) owner to postgres;
revoke all on function public.void_match_result_v1(uuid,uuid,jsonb,bigint) from public,anon,authenticated,service_role;
grant execute on function public.void_match_result_v1(uuid,uuid,jsonb,bigint) to authenticated;
notify pgrst,'reload schema';
reset lock_timeout;
