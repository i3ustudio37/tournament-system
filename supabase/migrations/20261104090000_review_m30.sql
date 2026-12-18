-- M30 review fixes (docs/review-m30-plan.md): CAND-01(2), CAND-02, CAND-04.
-- Down: docs/rollback/review-m30-down-m30.sql.
set lock_timeout = '5s';

-- M30 CAND-01(2): copy of the M24 body (20261029090000:608) with these
-- changes only, all limited to "in scope" corrections:
--   in scope = the receiving stage has no started match, its current draw is
--   kind 'advancement', and that draw passes advancement_snapshot_valid_v1
--   BEFORE the correction (unsupported configs keep the M24 behaviour).
--   * seat_updates relabels every qualifier, not only teams swapped in;
--   * a pure relabel (no swaps) still rewrites the snapshot;
--   * the rewritten snapshot is validated with the corrected entries and the
--     corrected round-1 fills; false -> advancement_tie (caller writes nothing).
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
  select * into draw from public.stage_draws
    where stage_id=destination.id and tournament_id=source.tournament_id and is_current;
  in_scope := found and draw.snapshot->>'kind'='advancement'
    and not exists(select 1 from public.matches m
      where m.stage_id=destination.id and m.tournament_id=source.tournament_id
        and (m.score_a is not null or m.score_b is not null or m.end_scores is not null
          or m.status<>'pending' or m.actual_started_at is not null))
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
  -- If an entire submitted roster changes, any started receiving match blocks
  -- the transition (same guard as apply_advancement_v1).
  for row_record in select m.* from public.matches m where m.stage_id=destination.id
    and (m.score_a is not null or m.score_b is not null or m.end_scores is not null or m.status<>'pending' or m.actual_started_at is not null)
  loop
    all_rows := all_rows || jsonb_build_array(jsonb_build_object('stage_id',destination.id,'match_id',row_record.id,'match_key',row_record.match_key,
      'old_a',row_record.team_a_id,'old_b',row_record.team_b_id,'new_a',row_record.team_a_id,'new_b',row_record.team_b_id,'blocked',true));
  end loop;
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

-- CAND-02: owner RPC that withdraws a submitted advancement so a corrected
-- score (refused with advancement_tie) can be written, then resubmitted.
-- Prologue mirrors apply_advancement_v1 (20260928110000:830); target rules
-- mirror apply :934-950; started predicate mirrors swiss_tiebreak_rule
-- :314-337; match CAS mirrors correct_match_score_v2 (20261102090000:283-284).
-- Every DML is filtered by tournament_id + division_id + stage_order >= target.
-- stage_advancement_overrides are intentionally kept.
create function public.withdraw_advancement_v1(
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
    and draw.is_current
  for update;
  if not found or current_draw.snapshot ->> 'kind' is distinct from 'advancement' then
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

  insert into public.stage_draw_audits (
    stage_id, tournament_id, stage_name, actor, reason,
    prev_version, next_version, prev_groups, next_groups
  ) values (
    p_target_stage_id, p_tournament_id, target_stage_name, (select auth.uid()),
    '撤回晉級', current_draw.version, null, current_draw.snapshot, null
  );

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

-- CAND-04: base is M25 20261030090000:4781-4947; only the check below the
-- original no_schedule test is new. ACL and owner are unchanged by replace.
create or replace function public.publish_tournament(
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

  -- M30 CAND-04 (ADR 0010:17): every division has a stage and every stage has
  -- a match. Same code as an empty schedule; the TS checklist is stricter.
  if exists (
    select 1
    from public.divisions as division_row
    where division_row.tournament_id = p_tournament_id
      and not exists (
        select 1 from public.stages as stage
        where stage.tournament_id = p_tournament_id
          and stage.division_id = division_row.id
      )
  ) or exists (
    select 1
    from public.stages as stage
    where stage.tournament_id = p_tournament_id
      and not exists (
        select 1 from public.matches as match_row
        where match_row.tournament_id = p_tournament_id
          and match_row.stage_id = stage.id
      )
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'no_schedule'
    );
  end if;

  -- A stage cannot exceed the generation envelope. Division batches may
  -- legitimately leave more than one batch of matches in the tournament, so
  -- do not impose a new tournament-wide cap on those existing workflows.
  if exists (select 1 from public.matches where tournament_id=p_tournament_id
    group by stage_id having pg_catalog.count(*) > private.schedule_match_limit_v1()) then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','invalid_payload');
  end if;

  -- Match the stored-row rule in classifyMatch: round-robin rows are never
  -- byes; an unplayed non-round-robin row is a walkover only when exactly one
  -- team is present and neither court nor time is assigned. Null/null
  -- placeholders are exempt only in elimination namespaces and only with no
  -- placement or match number, pending status, and no score. Half-placed rows
  -- remain unplaced matches.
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
        or (
          (
            match_row.match_key ~ '^se:'
            or match_row.match_key ~ '^de:'
            or match_row.match_key ~ '^gde:g[1-9][0-9]*:'
            or match_row.match_key ~ '^pl:'
          )
          and (
            match_row.team_a_id is null
            or match_row.team_b_id is null
          )
          and match_row.court_no is null
          and match_row.scheduled_at is null
          and match_row.match_no is null
          and match_row.status = 'pending'
          and match_row.score_a is null
          and match_row.score_b is null
        )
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

reset lock_timeout;
notify pgrst, 'reload schema';
