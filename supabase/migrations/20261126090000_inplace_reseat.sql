-- M48 (U2): correcting a source-stage score after advancement swaps the
-- team in place (docs/result-unwind-u2-plan.md §3.1, parent plan
-- docs/result-unwind-plan.md §3.3). Down: docs/rollback/inplace-reseat-down-m48.sql.
--
-- (a) private.atomic_score_resolve_v1: the M30 body
--     (20261104090000_review_m30.sql:14-289) verbatim except
--       1. in_scope no longer requires a receiving stage with no started match;
--       2. the started-match blocker loop runs after the snapshot rewrite
--          (order: new_entries -> receiving resolve -> snapshot rewrite ->
--          receiving_started -> check 5 -> other checks -> blocker loop ->
--          M30 corrected-snapshot validation -> return); with check 5 (in
--          scope) or all checks (out of scope) passing, it marks only started
--          matches of a team swapped out; with no swap, none;
--       3. the generic checks (plan §3.1(a) point 3) out of scope.
--     The returned shape is unchanged (no new key).
-- (b) public.preview_score_advancement_v1: read-only dry run of
--     correct_match_score_v2 with the same payload (no DML, no set_config).
-- (b2) public.correct_match_score_at_revision_v1: revision-bound wrapper
--     around correct_match_score_v2 (v2 itself is unchanged).
-- (c) public.confirm_stage_group_v1: the M46 body verbatim except step 3 and
--     the same-ranking check before the write.
-- No table, policy or other function changes.
set lock_timeout = '5s';

-- 0. M47 applied, M48 not; the replaced and the relied-on bodies are the ones
--    this migration was written against (md5 of prosrc, local DB at M47).
do $m48_precheck$
begin
  if to_regprocedure('public.void_match_result_v1(uuid,uuid,jsonb,bigint)') is null
     or to_regprocedure('public.preview_score_advancement_v1(uuid,jsonb,bigint)') is not null
     or to_regprocedure('public.correct_match_score_at_revision_v1(uuid,jsonb,bigint)') is not null then
    raise exception using errcode = '55000', message = 'm48_precheck_failed',
      detail = 'M48 needs M47 applied and M48 not yet applied.';
  end if;
  if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)'))
       is distinct from 'ba886114564a15ad05f95056672c1ba3'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('public.confirm_stage_group_v1(uuid,bigint,uuid,integer,jsonb)'))
       is distinct from 'e1620266780650dc8f45c77367e3bc83'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('public.correct_match_score_v1(uuid,bigint,jsonb)'))
       is distinct from '72fc64c32fac5e6926dd5278864618e0'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('public.correct_match_score_v2(uuid,jsonb)'))
       is distinct from 'fdd3f4a90f212b96d08d545c345a4196'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('public.forfeit_match_v1(uuid,jsonb,text)'))
       is distinct from '1ed3845eea339827414ccf7b473db4fb'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('private.advancement_snapshot_valid_v1(uuid,uuid,jsonb,jsonb,jsonb)'))
       is distinct from '707c2c77907605c56b24bf1db5bba639' then
    raise exception using errcode = '55000', message = 'm48_precheck_failed',
      detail = 'A function M48 replaces or relies on is not the M47 body.';
  end if;
end;
$m48_precheck$;

-- (a) ------------------------------------------------------------------------
create or replace function private.atomic_score_resolve_v1(
  p_stage_id uuid,p_target_id uuid,p_score_a integer,p_score_b integer,
  p_end_scores jsonb,p_status public.match_status
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  source public.stages%rowtype;
  destination public.stages%rowtype;
  local_plan jsonb;
  before_rank jsonb;
  after_rank jsonb;
  before_list jsonb;
  after_list jsonb;
  old_seat jsonb;
  new_seat jsonb;
  swaps jsonb := '{}'::jsonb;
  all_rows jsonb;
  entries jsonb := '[]'::jsonb;
  draws jsonb := '[]'::jsonb;
  new_entries jsonb;
  draw public.stage_draws%rowtype;
  snapshot jsonb;
  field text;
  array_value jsonb;
  item jsonb;
  row_record record;
  new_a uuid;
  new_b uuid;
  resolved jsonb;
  same_qualifiers boolean;
  used_qualifiers jsonb := '[]'::jsonb;
  seat_updates jsonb := '{}'::jsonb;
  submitted_ids jsonb;
  manual_candidates jsonb;
  in_scope boolean := false;
  new_fills jsonb;
  -- M48 (U2): receiving-stage state and the narrowed blocker decision.
  receiving_started boolean := false;
  narrow_blocked boolean := false;
begin
  select * into source from public.stages where id=p_stage_id;
  local_plan := private.atomic_score_stage_resolve_v1(p_stage_id,p_target_id,p_score_a,p_score_b,p_end_scores,p_status);
  if local_plan->'ok' is distinct from 'true'::jsonb then return local_plan; end if;
  all_rows := local_plan->'rows';
  -- Start/first-completion callers use the same six-argument rows contract.
  -- Only an already decided source result can correct a submitted transition.
  if source.config->>'advanceCount' is null or not exists (
    select 1 from public.matches m where m.id=p_target_id and m.stage_id=p_stage_id and m.status='done'
  ) then
    return jsonb_build_object('ok',true,'rows',all_rows,'entries',entries,'draws',draws);
  end if;
  -- A same-stage blocker takes precedence over ranking an inconsistent source.
  if exists(select 1 from jsonb_array_elements(all_rows) r join public.matches m on m.id=(r->>'match_id')::uuid
    where (r->'old_a' is distinct from r->'new_a' or r->'old_b' is distinct from r->'new_b')
      and (m.score_a is not null or m.score_b is not null or m.end_scores is not null or m.status<>'pending' or m.actual_started_at is not null)) then
    return jsonb_build_object('ok',true,'rows',all_rows,'entries',entries,'draws',draws);
  end if;
  select * into destination from public.stages where tournament_id=source.tournament_id
    and division_id=source.division_id and stage_order=source.stage_order+1;
  if not found or not exists(select 1 from public.stage_entries where stage_id=destination.id) then
    return jsonb_build_object('ok',true,'rows',all_rows,'entries',entries,'draws',draws);
  end if;
  -- M30: decide the CAND-01(2) scope from the state BEFORE this correction.
  -- M48 (U2): a started receiving stage no longer takes it out of scope.
  select * into draw from public.stage_draws
    where stage_id=destination.id and tournament_id=source.tournament_id and is_current;
  in_scope := found and draw.snapshot->>'kind'='advancement'
    and private.advancement_snapshot_valid_v1(source.tournament_id,destination.id,
      (select coalesce(jsonb_agg(jsonb_build_object('team_id',e.team_id,'group_no',e.group_no,
          'seed_in_stage',e.seed_in_stage) order by e.seed_in_stage,e.team_id),'[]'::jsonb)
        from public.stage_entries e where e.stage_id=destination.id and e.tournament_id=source.tournament_id),
      '[]'::jsonb,draw.snapshot) is true;
  draw := null;
  -- A first completion of a previously unsubmitted source does not auto-submit
  -- advancement; only an already submitted transition is refreshed here.
  before_rank := private.score_stage_ranking_v1(source.id,null,null,null,null,null);
  after_rank := private.score_stage_ranking_v1(source.id,p_target_id,p_score_a,p_score_b,p_end_scores,p_status);
  if after_rank->'ok' is distinct from 'true'::jsonb then return after_rank; end if;
  if before_rank->'ok' is distinct from 'true'::jsonb then return before_rank; end if;
  before_list := private.score_qualifiers_v1(source.id,before_rank->'ranking');
  after_list := private.score_qualifiers_v1(source.id,after_rank->'ranking');
  -- Legacy manual choices survive changes outside the qualification zone.
  -- Both sides must already need a manual decision: a newly created cut tie
  -- cannot reuse a roster that was previously determined by results alone.
  if before_list->>'code'='advancement_tie' and after_list->>'code'='advancement_tie'
    and coalesce(source.config->>'crossGroupRule','manual')='manual'
    and before_list->'open_places'=after_list->'open_places'
    and (select array_agg(r->>'team_id' order by r->>'team_id') from jsonb_array_elements(before_list->'guaranteed') r)
      is not distinct from (select array_agg(r->>'team_id' order by r->>'team_id') from jsonb_array_elements(after_list->'guaranteed') r) then
    select * into draw from public.stage_draws where stage_id=destination.id and is_current;
    -- A draw retains the original group/rank seat through override chains.
    -- Use it to distinguish candidates that lead to the same replacement.
    select coalesce(jsonb_agg(b),'[]'::jsonb) into manual_candidates
    from jsonb_array_elements(before_list->'contenders') b
    where (select count(*) from jsonb_array_elements(before_list->'contenders') c
        where c->'effective_team_id'=b->'effective_team_id')=1
      or not exists(select 1 from jsonb_array_elements(coalesce(draw.snapshot->'qualified','[]'::jsonb)) q
        where q->'teamId'=b->'effective_team_id')
      or exists(select 1 from jsonb_array_elements(coalesce(draw.snapshot->'qualified','[]'::jsonb)) q
        where q->'teamId'=b->'effective_team_id' and q->'group'=b->'group' and q->'rank'=b->'rank');
    -- Filler seats are refreshed below and are not submitted manual picks.
    select coalesce(jsonb_agg(to_jsonb(e.team_id)),'[]'::jsonb) into submitted_ids
    from public.stage_entries e where e.stage_id=destination.id
      and not exists(select 1 from jsonb_array_elements(coalesce(draw.snapshot->'fillers','[]'::jsonb)) f
        where f->>'teamId'=e.team_id::text);
    if jsonb_array_length(submitted_ids)=jsonb_array_length(after_list->'guaranteed')+(after_list->>'open_places')::integer
      and not exists(select 1 from jsonb_array_elements(after_list->'qualified') g
        where not submitted_ids @> jsonb_build_array(g->'team_id'))
      and not exists(
        select 1 from jsonb_array_elements(submitted_ids) id
        where not exists(select 1 from jsonb_array_elements(after_list->'qualified') g where g->'team_id'=id)
          and not exists(
            select 1 from jsonb_array_elements(after_list->'contenders') a
            join jsonb_array_elements(manual_candidates) b
              on b->'team_id'=a->'team_id' and b->'effective_team_id'=a->'effective_team_id'
            where a->'effective_team_id'=id
              -- Without a unique source seat, do not reinterpret a lost pick
              -- as another candidate that happens to share its replacement.
              and (select count(*) from jsonb_array_elements(manual_candidates) c
                where c->'effective_team_id'=id)=1
              -- A newly formed tied block needs a fresh decision if the
              -- submitted choices select only part of that block.
              and not (a->>'tied'='true'
                and (select count(*) from jsonb_array_elements(after_rank->'ranking') r
                  where r->'group'=a->'group' and r->'rank'=a->'rank')>(
                    select count(distinct c->'team_id') from jsonb_array_elements(manual_candidates) c
                    join jsonb_array_elements(after_list->'contenders') d on d->'team_id'=c->'team_id'
                      and d->'effective_team_id'=c->'effective_team_id'
                    where d->'group'=a->'group' and d->'rank'=a->'rank'
                      and submitted_ids @> jsonb_build_array(d->'effective_team_id')
                      and (select count(*) from jsonb_array_elements(manual_candidates) e
                        where e->'effective_team_id'=d->'effective_team_id')=1
                  )
                and (select array_agg(r->>'team_id' order by r->>'team_id') from jsonb_array_elements(after_rank->'ranking') r
                  where r->'group'=a->'group' and r->'rank'=a->'rank')
                  is distinct from (select array_agg(r->>'team_id' order by r->>'team_id') from jsonb_array_elements(before_rank->'ranking') r
                    where r->'group'=b->'group' and r->'rank'=b->'rank'))
          )
      ) then
      before_list := jsonb_build_object('ok',true,'qualified','[]'::jsonb);
      after_list := before_list;
    end if;
  end if;
  if after_list->'ok' is distinct from 'true'::jsonb then return after_list; end if;
  if before_list->'ok' is distinct from 'true'::jsonb then return before_list; end if;
  -- Identical qualifier sets leave the existing draw and seeding alone, even
  -- when revised point totals change a cross-group comparison.
  same_qualifiers := (select array_agg(r->>'team_id' order by r->>'team_id') from jsonb_array_elements(before_list->'qualified') r)
    is not distinct from (select array_agg(r->>'team_id' order by r->>'team_id') from jsonb_array_elements(after_list->'qualified') r);
  -- Keep every unchanged qualifier on its existing drawn seat. Assign the
  -- remaining winners to the vacated seats, preferring the same group/rank;
  -- a cross-group comparison may legitimately award that seat to another group.
  select coalesce(jsonb_agg(r->'team_id'),'[]'::jsonb) into used_qualifiers
    from jsonb_array_elements(after_list->'qualified') r
    where exists(select 1 from jsonb_array_elements(before_list->'qualified') b where b->'team_id'=r->'team_id');
  for old_seat in select old_rows.value from jsonb_array_elements(before_list->'qualified') old_rows(value)
    where not same_qualifiers and not exists(select 1 from jsonb_array_elements(after_list->'qualified') a where a->'team_id'=old_rows.value->'team_id')
    order by (old_rows.value->>'rank')::integer,(old_rows.value->>'group')::integer,old_rows.value->>'team_id'
  loop
    select r into new_seat from jsonb_array_elements(after_list->'qualified') r
      where not (used_qualifiers @> jsonb_build_array(r->'team_id'))
      order by (r->'group'=old_seat->'group' and r->'rank'=old_seat->'rank') desc,
        (r->>'rank')::integer,(r->>'group')::integer,r->>'team_id' limit 1;
    if new_seat is null then return jsonb_build_object('ok',false,'code','advancement_tie'); end if;
    used_qualifiers := used_qualifiers || jsonb_build_array(new_seat->'team_id');
    swaps := swaps || jsonb_build_object(old_seat->>'team_id',new_seat->'team_id');
    seat_updates := seat_updates || jsonb_build_object(new_seat->>'team_id',
      jsonb_build_object('group',new_seat->'group','rank',new_seat->'rank'));
  end loop;
  -- M30: in scope, every qualifier carries its corrected group/rank label.
  if in_scope then
    select coalesce(jsonb_object_agg(r->>'team_id',jsonb_build_object('group',r->'group','rank',r->'rank')),'{}'::jsonb)
      into seat_updates from jsonb_array_elements(after_list->'qualified') r;
  end if;
  -- Refresh fillers too: their source group/rank remains fixed in the draw.
  select * into draw from public.stage_draws where stage_id=destination.id and is_current;
  if found and draw.snapshot->>'kind'='advancement' then
    for old_seat in select value from jsonb_array_elements(draw.snapshot->'fillers') loop
      select r into new_seat from jsonb_array_elements(after_rank->'ranking') r
        where r->'group'=old_seat->'group' and r->'rank'=old_seat->'rank'
          -- Like fillBestNext's available pool, exclude removed teams and
          -- occupants of other seats after the planned qualifier/filler swaps.
          and not exists(select 1 from public.stage_advancement_overrides o
            where o.stage_id=source.id and o.team_id::text=r->>'team_id')
          and not exists(select 1 from public.stage_entries e where e.stage_id=destination.id
            and to_jsonb(e.team_id)<>old_seat->'teamId'
            and coalesce(swaps->e.team_id::text,to_jsonb(e.team_id))=r->'team_id')
          and (r->>'tied'='false' or (
            -- A saved draw identifies one member of an unchanged source tie.
            -- Compare the full block, before filtering ineligible candidates.
            r->'team_id'=old_seat->'teamId'
            and (select array_agg(b->>'team_id' order by b->>'team_id')
              from jsonb_array_elements(before_rank->'ranking') b
              where b->'group'=old_seat->'group' and b->'rank'=old_seat->'rank')
              is not distinct from (select array_agg(a->>'team_id' order by a->>'team_id')
                from jsonb_array_elements(after_rank->'ranking') a
                where a->'group'=old_seat->'group' and a->'rank'=old_seat->'rank')
          ));
      if new_seat is null then return jsonb_build_object('ok',false,'code','advancement_tie'); end if;
      if old_seat->'teamId' is distinct from new_seat->'team_id' then
        swaps := swaps || jsonb_build_object(old_seat->>'teamId',new_seat->'team_id');
      end if;
    end loop;
  end if;
  -- M30: in scope, a pure relabel (same teams, new group/rank) still proceeds.
  if swaps='{}'::jsonb and not (in_scope and exists(
    select 1 from jsonb_array_elements(after_list->'qualified') r
    where not exists(select 1 from jsonb_array_elements(coalesce(draw.snapshot->'qualified','[]'::jsonb)) q
      where q->'teamId'=r->'team_id' and q->'group'=r->'group' and q->'rank'=r->'rank'))) then
    return jsonb_build_object('ok',true,'rows',all_rows,'entries',entries,'draws',draws);
  end if;
  select jsonb_agg(jsonb_build_object('team_id',coalesce(swaps->e.team_id::text,to_jsonb(e.team_id)),
    'group_no',e.group_no,'seed_in_stage',e.seed_in_stage) order by e.seed_in_stage,e.team_id)
  into new_entries from public.stage_entries e where stage_id=destination.id;
  if (select count(distinct r->>'team_id') from jsonb_array_elements(new_entries) r)<>jsonb_array_length(new_entries) then
    return jsonb_build_object('ok',false,'code','advancement_tie');
  end if;
  entries := jsonb_build_array(jsonb_build_object('stage_id',destination.id,'rows',new_entries));
  resolved := private.atomic_score_stage_resolve_v1(destination.id,null,null,null,null,null,swaps);
  if resolved->'ok' is distinct from 'true'::jsonb then return resolved; end if;
  all_rows := all_rows || (resolved->'rows');
  if draw.id is not null then
    snapshot := draw.snapshot;
    foreach field in array array['qualified','fillers','seeds','firstRound','inputTeamIds','byeTeamIds','order','groups','bracketOrders'] loop
      if not (snapshot ? field) then continue; end if;
      array_value := '[]'::jsonb;
      for item in select value from jsonb_array_elements(snapshot->field) loop
        if jsonb_typeof(item)='array' then
          select coalesce(jsonb_agg(coalesce(swaps->(value#>>'{}'),value) order by ord),'[]'::jsonb) into item
          from jsonb_array_elements(item) with ordinality elements(value,ord);
        elsif jsonb_typeof(item)='string' then item := coalesce(swaps->(item#>>'{}'),item);
        elsif field='firstRound' then
          item := jsonb_set(jsonb_set(item,'{teamAId}',coalesce(swaps->(item->>'teamAId'),item->'teamAId')),'{teamBId}',coalesce(swaps->(item->>'teamBId'),item->'teamBId'));
        else
          item := jsonb_set(item,'{teamId}',coalesce(swaps->(item->>'teamId'),item->'teamId'));
          item := item || coalesce(seat_updates->(item->>'teamId'),'{}'::jsonb);
        end if;
        array_value := array_value || jsonb_build_array(item);
      end loop;
      if field='inputTeamIds' then select coalesce(jsonb_agg(value order by value),'[]'::jsonb) into array_value from jsonb_array_elements(array_value); end if;
      if field='qualified' then
        select coalesce(jsonb_agg(value order by (value->>'group')::integer,(value->>'rank')::integer,value->>'teamId'),'[]'::jsonb)
        into array_value from jsonb_array_elements(array_value);
      end if;
      snapshot := jsonb_set(snapshot,array[field],array_value);
    end loop;
    draws := jsonb_build_array(jsonb_build_object('id',draw.id,'stage_id',destination.id,'snapshot',snapshot));
  end if;
  -- M48 (U2): the started-match blocker below was moved here, after the
  -- snapshot rewrite (it only appends to all_rows; the rewrite only reads
  -- draw, swaps and seat_updates), so these checks see the rewritten snapshot.
  -- Same "started" predicate as M30, computed once.
  receiving_started := exists(select 1 from public.matches m
    where m.stage_id=destination.id and m.tournament_id=source.tournament_id
      and (m.score_a is not null or m.score_b is not null or m.end_scores is not null
        or m.status<>'pending' or m.actual_started_at is not null));
  if receiving_started then
    -- Check 5, both paths: no later stage of this division holds entries.
    narrow_blocked := not exists(select 1 from public.stages later
      join public.stage_entries e on e.stage_id=later.id and e.tournament_id=source.tournament_id
      where later.tournament_id=source.tournament_id and later.division_id=destination.division_id
        and later.stage_order>destination.stage_order);
    -- Outside the advancement-snapshot scope: the other generic checks.
    if narrow_blocked and not in_scope then
      narrow_blocked := coalesce(
        -- 1. receiving format
        destination.format::text in ('single_elim','double_elim','round_robin','swiss')
        -- 2. the roster equals the qualifier list, before and after
        and (select coalesce(array_agg(e.team_id::text order by e.team_id::text),array[]::text[])
            from public.stage_entries e where e.stage_id=destination.id and e.tournament_id=source.tournament_id)
          = (select coalesce(array_agg(q->>'team_id' order by q->>'team_id'),array[]::text[])
            from jsonb_array_elements(before_list->'qualified') q)
        and (select coalesce(array_agg(n->>'team_id' order by n->>'team_id'),array[]::text[])
            from jsonb_array_elements(new_entries) n)
          = (select coalesce(array_agg(q->>'team_id' order by q->>'team_id'),array[]::text[])
            from jsonb_array_elements(after_list->'qualified') q)
        -- 3. every team out holds an entry; every team in holds none; no repeats
        and not exists(select 1 from jsonb_each(swaps) s where not exists(
          select 1 from public.stage_entries e where e.stage_id=destination.id
            and e.tournament_id=source.tournament_id and e.team_id::text=s.key))
        and not exists(select 1 from jsonb_each(swaps) s join public.stage_entries e
          on e.stage_id=destination.id and e.tournament_id=source.tournament_id
            and e.team_id::text=s.value#>>'{}')
        and (select count(distinct s.value) from jsonb_each(swaps) s)=(select count(*) from jsonb_each(swaps))
        -- 4. every team in a receiving match holds an entry (before)
        and not exists(select 1 from public.matches m
          cross join lateral (values (m.team_a_id),(m.team_b_id)) t(team_id)
          where m.stage_id=destination.id and m.tournament_id=source.tournament_id
            and t.team_id is not null
            and not exists(select 1 from public.stage_entries e where e.stage_id=destination.id
              and e.tournament_id=source.tournament_id and e.team_id=t.team_id))
        -- 6. no team in has withdrawn or was removed from the source stage
        and not exists(select 1 from jsonb_each(swaps) s where exists(
            select 1 from public.team_withdrawals w
            where w.tournament_id=source.tournament_id and w.team_id::text=s.value#>>'{}')
          or exists(select 1 from public.stage_advancement_overrides o
            where o.stage_id=source.id and o.tournament_id=source.tournament_id
              and o.team_id::text=s.value#>>'{}'))
        -- 7. the current draw, by kind: none; groups/bracket valid before and
        --    after; any other kind fails
        and (draw.id is null or (draw.tournament_id=source.tournament_id
          and draw.snapshot->>'kind' in ('groups','bracket')
          and private.stage_draw_snapshot_valid_v1(source.tournament_id,destination.id,draw.snapshot,
            (select coalesce(jsonb_agg(jsonb_build_object('team_id',e.team_id,'group_no',e.group_no,
                'seed_in_stage',e.seed_in_stage) order by e.seed_in_stage,e.team_id),'[]'::jsonb)
              from public.stage_entries e where e.stage_id=destination.id and e.tournament_id=source.tournament_id)) is true
          and private.stage_draw_snapshot_valid_v1(source.tournament_id,destination.id,snapshot,new_entries) is true))
        -- 8. (seed_in_stage, group_no) identifies one entry; seeds are set
        and not exists(select 1 from public.stage_entries e where e.stage_id=destination.id
          and e.tournament_id=source.tournament_id and e.seed_in_stage is null)
        and not exists(select 1 from public.stage_entries e where e.stage_id=destination.id
          and e.tournament_id=source.tournament_id group by e.seed_in_stage,e.group_no having count(*)>1),
        false);
    end if;
  end if;
  -- If an entire submitted roster changes, any started receiving match blocks
  -- the transition (same guard as apply_advancement_v1). M48: when the checks
  -- above pass, only started matches of a team that is swapped out; with no
  -- swap, none.
  for row_record in select m.* from public.matches m where m.stage_id=destination.id
    and m.tournament_id=source.tournament_id and swaps<>'{}'::jsonb
    and (m.score_a is not null or m.score_b is not null or m.end_scores is not null or m.status<>'pending' or m.actual_started_at is not null)
    and (not narrow_blocked or coalesce(swaps ? m.team_a_id::text,false) or coalesce(swaps ? m.team_b_id::text,false))
  loop
    all_rows := all_rows || jsonb_build_array(jsonb_build_object('stage_id',destination.id,'match_id',row_record.id,'match_key',row_record.match_key,
      'old_a',row_record.team_a_id,'old_b',row_record.team_b_id,'new_a',row_record.team_a_id,'new_b',row_record.team_b_id,'blocked',true));
  end loop;
  -- M30: validate the corrected snapshot against the corrected entries and the
  -- corrected round-1 seats. Nothing has been written yet, so a refusal here
  -- leaves the score, entries, draw, audits and revision unchanged.
  if in_scope then
    select coalesce(jsonb_agg(jsonb_build_object('match_id',m.id,
        'team_a_id',case when r.value is null then to_jsonb(m.team_a_id) else r.value->'new_a' end,
        'team_b_id',case when r.value is null then to_jsonb(m.team_b_id) else r.value->'new_b' end)
        order by m.match_key),'[]'::jsonb)
      into new_fills
      from public.matches m
      left join lateral (select x.value from jsonb_array_elements(resolved->'rows') x(value)
        where x.value->>'match_id'=m.id::text limit 1) r on true
      where m.stage_id=destination.id and m.tournament_id=source.tournament_id and m.round_no=1;
    if snapshot is null or private.advancement_snapshot_valid_v1(source.tournament_id,destination.id,
        new_entries,new_fills,snapshot) is not true then
      return jsonb_build_object('ok',false,'code','advancement_tie');
    end if;
  end if;
  return jsonb_build_object('ok',true,'rows',all_rows,'entries',entries,'draws',draws);
end;
$$;

revoke execute on function private.atomic_score_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status)
  from public, anon, authenticated, service_role;

-- (b) ------------------------------------------------------------------------
-- Dry run for the confirmation dialog and the refusal message. Same payload as
-- correct_match_score_v2; the validation from v2 (20261110090000:689-762 and
-- :779-855) is copied verbatim, so the resolver receives the same six
-- arguments as the save. Returns ids, match numbers and flags only.
create function public.preview_score_advancement_v1(
  p_tournament_id uuid,
  p_payload jsonb,
  p_revision bigint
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
  receiving_format text;
  blocked_total integer;
  swaps jsonb;
begin
  -- Owner before lock (one code, whatever the payload), lock, nesting marker,
  -- then the caller's revision.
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
  if p_revision is null or p_revision < 0 or p_revision > 9007199254740991
     or p_revision is distinct from (
       select tournament.schedule_revision from public.tournaments as tournament
       where tournament.id = p_tournament_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;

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

  -- The receiving stage: same division, next stage_order, with a roster.
  select stage.format::text into receiving_format
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = stage_row.division_id
    and stage.stage_order = stage_row.stage_order + 1
    and exists (
      select 1 from public.stage_entries as entry
      where entry.tournament_id = p_tournament_id and entry.stage_id = stage.id
    );

  resolution := private.atomic_score_resolve_v1(
    target.stage_id, target.id, next_score_a, next_score_b, next_end_scores, next_status
  );
  if resolution -> 'ok' is distinct from 'true'::jsonb then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code',
      case when resolution->>'code' in ('advancement_tie','advancement_incomplete') then resolution->>'code' else 'unsupported_graph' end,
      'receiving_format',receiving_format);
  end if;
  select coalesce(pg_catalog.jsonb_agg(value order by value ->> 'stage_id', value ->> 'match_key'), '[]'::jsonb)
  into changed from pg_catalog.jsonb_array_elements(resolution -> 'rows') as item(value)
  where private.atomic_score_uuid_v1(value -> 'match_id') <> target.id
    and ((value -> 'old_a') is distinct from (value -> 'new_a')
      or (value -> 'old_b') is distinct from (value -> 'new_b')
      or value -> 'blocked' = 'true'::jsonb);
  if pg_catalog.jsonb_array_length(changed) > private.schedule_match_limit_v1() then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','unsupported_graph',
      'receiving_format',receiving_format);
  end if;

  -- Same filter and order as correct_match_score_v2 (:874-882), at most 8.
  select count(*)::integer,
    coalesce(pg_catalog.jsonb_agg(listed.item order by listed.stage_id, listed.match_key)
      filter (where listed.ord_no <= 8), '[]'::jsonb)
  into blocked_total, blocked
  from (
    select refs.stage_id, refs.match_key,
      pg_catalog.jsonb_build_object('stage_id', refs.stage_id, 'match_id', refs.match_id,
        'match_key', refs.match_key, 'match_no', match.match_no) as item,
      pg_catalog.row_number() over (order by refs.stage_id, refs.match_key) as ord_no
    from (
      select distinct value->>'stage_id' as stage_id, value->>'match_key' as match_key, value->>'match_id' as match_id
      from pg_catalog.jsonb_array_elements(changed) as item(value)
    ) refs
    join public.matches as match on match.id = refs.match_id::uuid
      and match.tournament_id = p_tournament_id
    where match.score_a is not null or match.score_b is not null
       or match.end_scores is not null or match.status <> 'pending' or match.actual_started_at is not null
  ) listed;

  -- Seats whose team changes: the planned receiving roster against the
  -- current one, by (seed_in_stage, group_no).
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'out_team_id', entry.team_id, 'in_team_id', planned.value->>'team_id',
      'seed_in_stage', entry.seed_in_stage, 'group_no', entry.group_no)
    order by entry.seed_in_stage, entry.group_no), '[]'::jsonb)
  into swaps
  from pg_catalog.jsonb_array_elements(resolution -> 'entries') as plan(value)
  cross join lateral pg_catalog.jsonb_array_elements(plan.value -> 'rows') as planned(value)
  join public.stage_entries as entry
    on entry.tournament_id = p_tournament_id
   and entry.stage_id = private.atomic_score_uuid_v1(plan.value -> 'stage_id')
   and entry.seed_in_stage is not distinct from (planned.value->>'seed_in_stage')::integer
   and entry.group_no is not distinct from (planned.value->>'group_no')::integer
  where entry.team_id::text is distinct from planned.value->>'team_id';

  return pg_catalog.jsonb_build_object(
    'version',1,'ok',true,'revision',locked_revision,
    'receiving_format',receiving_format,
    'blocked',blocked,'truncated',blocked_total > 8,
    'swaps',swaps,
    'relabeled',pg_catalog.jsonb_array_length(coalesce(resolution -> 'draws','[]'::jsonb)) > 0
      and swaps = '[]'::jsonb);
end;
$$;

alter function public.preview_score_advancement_v1(uuid,jsonb,bigint) owner to postgres;
revoke all on function public.preview_score_advancement_v1(uuid,jsonb,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.preview_score_advancement_v1(uuid,jsonb,bigint) to authenticated;

-- (b2) -----------------------------------------------------------------------
-- The save bound to the revision the dry run saw. The tournament lock is
-- transaction-level and re-entrant, so correct_match_score_v2 takes it again
-- and runs every one of its checks unchanged (cf. forfeit_match_v1,
-- 20261115090000_operation_log.sql:278-286).
create function public.correct_match_score_at_revision_v1(
  p_tournament_id uuid,
  p_payload jsonb,
  p_revision bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','not_owner');
  end if;
  if p_revision is null or p_revision < 0 or p_revision > 9007199254740991
     or p_revision is distinct from (
       select tournament.schedule_revision from public.tournaments as tournament
       where tournament.id = p_tournament_id) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
  end if;
  return public.correct_match_score_v2(p_tournament_id, p_payload);
end;
$$;

alter function public.correct_match_score_at_revision_v1(uuid,jsonb,bigint) owner to postgres;
revoke all on function public.correct_match_score_at_revision_v1(uuid,jsonb,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.correct_match_score_at_revision_v1(uuid,jsonb,bigint) to authenticated;

-- (c) ------------------------------------------------------------------------
create or replace function public.confirm_stage_group_v1(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_stage_id uuid,
  p_group_no integer,
  p_ranking jsonb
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
  v_format text;
  v_config jsonb;
  -- M46 (G5): the stage's place in its division.
  v_division_id uuid;
  v_stage_order integer;
  v_group_count integer;
  v_team_ids uuid[];
  v_group_size integer;
  v_count integer;
  v_item jsonb;
  v_team_id uuid;
  v_seen uuid[] := array[]::uuid[];
  v_ranks integer[] := array[]::integer[];
  v_ranking jsonb;
  -- M48 (U2): replacing an existing confirmation after advancement.
  v_reconfirm boolean := false;
  v_existing jsonb;
begin
  -- 1. Owner before lock (one failure code), lock, transaction state, revision.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers', true);
  if pg_catalog.strpos(
    ',' || coalesce(marker, '') || ',',
    ',' || p_tournament_id::text || ','
  ) <> 0 then
    return pg_catalog.jsonb_build_object('status', 'invalid_transaction_state');
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if current_revision is null then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object('status', 'stale_revision');
  end if;

  if not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    return pg_catalog.jsonb_build_object('status', 'not_published');
  end if;

  -- 2. The stage, its format and the group.
  select stage.format::text, stage.config, stage.division_id, stage.stage_order
  into v_format, v_config, v_division_id, v_stage_order
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id;

  if v_format is null then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;

  v_group_count := private.stage_group_confirmation_group_count_v1(v_format, v_config);
  if v_group_count is null then
    return pg_catalog.jsonb_build_object('status', 'invalid_format');
  end if;

  -- M46 (G5, P2-2): an elimination stage only as its division's last stage
  -- (no stage row of the same division with a larger stage_order, drawn or not).
  if v_format in ('single_elim', 'double_elim') and exists (
    select 1 from public.stages as later
    where later.division_id = v_division_id
      and later.stage_order > v_stage_order
  ) then
    return pg_catalog.jsonb_build_object('status', 'invalid_format');
  end if;

  v_team_ids := private.stage_group_confirmation_teams_v1(p_stage_id, v_group_count, p_group_no);
  v_group_size := pg_catalog.cardinality(v_team_ids);
  if v_group_size = 0 then
    return pg_catalog.jsonb_build_object('status', 'invalid_group');
  end if;

  -- 3. Frozen once advancement out of this stage was submitted.
  --    M48 (U2): except to replace an existing, non-legacy confirmation of this
  --    group with a different ranking (a corrected score changed the ranks).
  if private.stage_group_confirmation_submitted_v1(p_stage_id) then
    select confirmation.ranking
    into v_existing
    from public.stage_group_confirmations as confirmation
    where confirmation.tournament_id = p_tournament_id
      and confirmation.stage_id = p_stage_id
      and confirmation.group_no = p_group_no
      and not confirmation.legacy
      and confirmation.ranking is not null;
    if not found then
      return pg_catalog.jsonb_build_object('status', 'advancement_submitted');
    end if;
    v_reconfirm := true;
  end if;

  -- 4. The ranking: [{teamId, rank}], exactly these two keys per element.
  --    Round robin / Swiss: every team of the group, rank 1..N.
  --    Group double elimination: a subset of the group (1..N rows), rank 1..N.
  --    M46: single / double elimination (last stage): a subset of the stage's
  --    teams (1..N rows), rank 1..N (N = the stage's team count), ties allowed.
  if p_ranking is null
     or pg_catalog.jsonb_typeof(p_ranking) <> 'array'
     or pg_catalog.octet_length(p_ranking::text) > 65536 then
    return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
  end if;

  v_count := pg_catalog.jsonb_array_length(p_ranking);
  if v_count < 1 or v_count > v_group_size
     or (v_format not in ('group_double_elim', 'single_elim', 'double_elim') -- M46
       and v_count <> v_group_size) then
    return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
  end if;

  for v_item in select element.value from pg_catalog.jsonb_array_elements(p_ranking) as element
  loop
    if pg_catalog.jsonb_typeof(v_item) <> 'object'
       or (select pg_catalog.array_agg(item_key order by item_key)
           from pg_catalog.jsonb_object_keys(v_item) as item_key)
          is distinct from array['rank', 'teamId']::text[]
       or pg_catalog.jsonb_typeof(v_item -> 'teamId') <> 'string'
       or (v_item ->> 'teamId') !~*
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not private.stage_plan_json_integer_v1(v_item -> 'rank', 1, v_group_size) then
      return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
    end if;

    v_team_id := (v_item ->> 'teamId')::uuid;
    if v_team_id = any(v_seen) or not (v_team_id = any(v_team_ids)) then
      return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
    end if;

    v_seen := pg_catalog.array_append(v_seen, v_team_id);
    v_ranks := pg_catalog.array_append(v_ranks, (v_item ->> 'rank')::numeric::integer);
  end loop;

  -- Store the parsed values only, in one canonical order.
  select pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('teamId', parsed.team_id::text, 'rank', parsed.team_rank)
           order by parsed.team_rank, parsed.team_id)
  into v_ranking
  from rows from (pg_catalog.unnest(v_seen), pg_catalog.unnest(v_ranks)) as parsed(team_id, team_rank);

  -- M48 (U2): a replacement after advancement must change the ranking.
  if v_reconfirm and v_existing = v_ranking then
    return pg_catalog.jsonb_build_object('status', 'advancement_submitted');
  end if;

  -- 5. Write (a legacy marker becomes an ordinary confirmation) and bump.
  insert into public.stage_group_confirmations as confirmation (
    tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at
  ) values (
    p_tournament_id, p_stage_id, p_group_no, v_ranking, false,
    (select auth.uid()), pg_catalog.clock_timestamp()
  )
  on conflict (stage_id, group_no) do update
  set ranking = excluded.ranking,
      legacy = false,
      confirmed_by = excluded.confirmed_by,
      confirmed_at = excluded.confirmed_at;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001',
      message = 'confirm_stage_group_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object('status', 'ok', 'revision', next_revision);
end;
$$;

alter function public.confirm_stage_group_v1(uuid, bigint, uuid, integer, jsonb) owner to postgres;
revoke all on function public.confirm_stage_group_v1(uuid, bigint, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.confirm_stage_group_v1(uuid, bigint, uuid, integer, jsonb)
  to authenticated;

notify pgrst, 'reload schema';

reset lock_timeout;
