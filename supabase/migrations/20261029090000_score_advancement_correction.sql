-- F1: score corrections also travel across a submitted stage transition.
-- No caller-supplied participant changes: all plans are derived under the
-- existing tournament lock. Keep the six-argument resolver and RPC contracts.
set lock_timeout = '5s';

create function private.atomic_score_stage_resolve_v1(
  p_stage_id uuid,
  p_target_id uuid,
  p_score_a integer,
  p_score_b integer,
  p_end_scores jsonb,
  p_status public.match_status,
  p_swaps jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  graph jsonb;
  feeds jsonb;
  processed jsonb := '{}'::jsonb;
  outcomes jsonb := '{}'::jsonb;
  slots jsonb := '{}'::jsonb;
  rows jsonb := '[]'::jsonb;
  stage_row public.stages%rowtype;
  row_record public.matches%rowtype;
  source jsonb;
  band_result jsonb;
  source_key text;
  a uuid;
  b uuid;
  winner uuid;
  loser uuid;
  row_score_a integer;
  row_score_b integer;
  row_end_scores jsonb;
  row_status public.match_status;
  remaining integer;
  found_row boolean;
  points_to_win integer;
  ends_limit integer;
  mode text;
begin
  select * into stage_row from public.stages where id = p_stage_id;
  if not found then return pg_catalog.jsonb_build_object('ok', false); end if;
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  mode := stage_row.config #>> '{time,mode}';
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  graph := private.atomic_score_graph_v1(p_stage_id);
  if graph -> 'ok' <> 'true'::jsonb then return pg_catalog.jsonb_build_object('ok', false); end if;
  feeds := graph -> 'feeds';
  select pg_catalog.count(*) into remaining from public.matches where stage_id = p_stage_id;

  while remaining > 0 loop
    found_row := false;
    for row_record in
      select match.* from public.matches as match
      where match.stage_id = p_stage_id and not (processed ? match.match_key)
      order by match.match_key, match.id
    loop
      source := feeds #> array[row_record.match_key, 'a'];
      if source is not null and source <> 'null'::jsonb then
        if source ->> 'kind' = 'band' then
          if not private.atomic_score_closed_keys_v1(
               source, array['kind', 'sources', 'seedRank']
             )
             or pg_catalog.jsonb_typeof(source -> 'sources') <> 'array'
             or private.atomic_score_int_v1(source -> 'seedRank') is null then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if exists (
            select 1
            from pg_catalog.jsonb_array_elements_text(source -> 'sources') as item(value)
            where not (processed ? item.value)
          ) then
            continue;
          end if;
        else
          if not private.atomic_score_closed_keys_v1(source, array['from', 'kind'])
             or source ->> 'kind' not in ('winner', 'loser')
             or pg_catalog.jsonb_typeof(source -> 'from') <> 'string' then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if not (processed ? (source ->> 'from')) then continue; end if;
        end if;
      end if;
      source := feeds #> array[row_record.match_key, 'b'];
      if source is not null and source <> 'null'::jsonb then
        if source ->> 'kind' = 'band' then
          if not private.atomic_score_closed_keys_v1(
               source, array['kind', 'sources', 'seedRank']
             )
             or pg_catalog.jsonb_typeof(source -> 'sources') <> 'array'
             or private.atomic_score_int_v1(source -> 'seedRank') is null then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if exists (
            select 1
            from pg_catalog.jsonb_array_elements_text(source -> 'sources') as item(value)
            where not (processed ? item.value)
          ) then
            continue;
          end if;
        else
          if not private.atomic_score_closed_keys_v1(source, array['from', 'kind'])
             or source ->> 'kind' not in ('winner', 'loser')
             or pg_catalog.jsonb_typeof(source -> 'from') <> 'string' then
            return pg_catalog.jsonb_build_object('ok', false);
          end if;
          if not (processed ? (source ->> 'from')) then continue; end if;
        end if;
      end if;
      found_row := true;

      source := feeds #> array[row_record.match_key, 'a'];
      if source is null or source = 'null'::jsonb then
        a := coalesce(private.atomic_score_uuid_v1(p_swaps -> row_record.team_a_id::text), row_record.team_a_id);
      elsif source ->> 'kind' = 'band' then
        band_result := private.atomic_score_band_feed_team_v1(p_stage_id, outcomes, source);
        if band_result -> 'ok' is distinct from 'true'::jsonb then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;
        if band_result -> 'ready' = 'true'::jsonb then
          a := private.atomic_score_uuid_v1(band_result -> 'team_id');
        else
          a := null;
        end if;
      else
        a := private.atomic_score_uuid_v1(outcomes #> array[source ->> 'from', source ->> 'kind']);
      end if;
      source := feeds #> array[row_record.match_key, 'b'];
      if source is null or source = 'null'::jsonb then
        b := coalesce(private.atomic_score_uuid_v1(p_swaps -> row_record.team_b_id::text), row_record.team_b_id);
      elsif source ->> 'kind' = 'band' then
        band_result := private.atomic_score_band_feed_team_v1(p_stage_id, outcomes, source);
        if band_result -> 'ok' is distinct from 'true'::jsonb then
          return pg_catalog.jsonb_build_object('ok', false);
        end if;
        if band_result -> 'ready' = 'true'::jsonb then
          b := private.atomic_score_uuid_v1(band_result -> 'team_id');
        else
          b := null;
        end if;
      else
        b := private.atomic_score_uuid_v1(outcomes #> array[source ->> 'from', source ->> 'kind']);
      end if;

      row_score_a := case when row_record.id = p_target_id then p_score_a else row_record.score_a end;
      row_score_b := case when row_record.id = p_target_id then p_score_b else row_record.score_b end;
      row_end_scores := case when row_record.id = p_target_id then p_end_scores else row_record.end_scores end;
      row_status := case when row_record.id = p_target_id then p_status else row_record.status end;

      -- A winners-champion win in reset game one voids game two.
      if row_record.match_key = 'de:gf:2'
         and (outcomes #>> '{de:gf:1,winner}') is not null
         and (slots #>> '{de:gf:1,a}') is not null
         and (outcomes #>> '{de:gf:1,winner}') = (slots #>> '{de:gf:1,a}') then
        a := null; b := null;
      end if;

      slots := pg_catalog.jsonb_set(slots, array[row_record.match_key],
        pg_catalog.jsonb_build_object('a', a, 'b', b));
      winner := null; loser := null;
      if (a is null) <> (b is null)
         and row_record.court_no is null and row_record.scheduled_at is null
         and (
           (a is null and coalesce(
             feeds #> array[row_record.match_key, 'a'], 'null'::jsonb) = 'null'::jsonb)
           or (b is null and coalesce(
             feeds #> array[row_record.match_key, 'b'], 'null'::jsonb) = 'null'::jsonb)
         ) then
        winner := coalesce(a, b);
      elsif a is not null and b is not null
         and row_record.team_a_id is not distinct from a
         and row_record.team_b_id is not distinct from b
         and row_status = 'done'
         and private.atomic_score_state_valid_v1(
           mode, points_to_win, ends_limit, row_score_a, row_score_b,
           row_end_scores, row_status, false
         ) then
        if row_score_a > row_score_b then winner := a; loser := b;
        else winner := b; loser := a; end if;
      end if;
      outcomes := pg_catalog.jsonb_set(outcomes, array[row_record.match_key],
        pg_catalog.jsonb_build_object('winner', winner, 'loser', loser));
      processed := pg_catalog.jsonb_set(processed, array[row_record.match_key], 'true'::jsonb);
      rows := rows || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'stage_id', row_record.stage_id,
        'match_id', row_record.id,
        'match_key', row_record.match_key,
        'old_a', row_record.team_a_id,
        'old_b', row_record.team_b_id,
        'new_a', a,
        'new_b', b));
      remaining := remaining - 1;
      exit;
    end loop;
    if not found_row then return pg_catalog.jsonb_build_object('ok', false); end if;
  end loop;
  return pg_catalog.jsonb_build_object('ok', true, 'rows', rows, 'outcomes', outcomes);
end;
$$;

create function private.score_swiss_values_v1(p_results jsonb,p_rule text)
returns jsonb language sql immutable set search_path='' as $$
  with entries as (
    select id,case when r->>'a'=id then r->>'b' else r->>'a' end as opponent,
      r->>'winner'=id as won,(r->>'round')::integer as round
    from jsonb_array_elements(p_results) r
    cross join lateral (select r->>'a' id union all select r->>'b') ids where id is not null
  ), lines as (
    select id,count(*) filter(where won)::integer wins,count(*) filter(where opponent is null)::integer byes
    from entries group by id
  ), parts as (
    select e.*,case when opponent is null then
        case when p_rule like '%self=virtual%' then 2*l.wins else 0 end
      else 2*o.wins-case when p_rule like '%opp=half%' then 1 when p_rule like '%opp=none%' then 2 else 0 end*o.byes end as contribution
    from entries e join lines l on l.id=e.id left join lines o on o.id=e.opponent
  ), sums as (
    select id,sum(contribution) ow,
      sum(contribution)-case when count(*)>=2 then min(contribution) else 0 end owc1,
      sum(contribution)-case when count(*)>=3 then min(contribution)+max(contribution) else 0 end owm,
      sum(contribution) filter(where won) bow,
      2*sum(case when won then (select max(round) from entries)-round+1 else 0 end) prog
    from parts group by id
  ), swiss_totals as (
    select s.*, (select sum(case when p.opponent is null then
      case when p_rule like '%self=virtual%' then s.ow else 0 end else other.ow end)
      from parts p left join sums other on other.id=p.opponent where p.id=s.id) oow
    from sums s
  ) select coalesce(jsonb_object_agg(id,jsonb_build_object('ow',ow,'owc1',owc1,'owm',owm,'oow',oow,'bow',coalesce(bow,0),'prog',prog)),'{}'::jsonb) from swiss_totals;
$$;
-- Rank a tied round-robin block. Every partial split restarts head-to-head
-- within the smaller block, matching engine/tiebreak.ts.
create function private.score_rank_block_v1(
  p_stage_id uuid, p_group integer, p_ids uuid[], p_results jsonb,
  p_rule text, p_step integer default 0
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  buckets jsonb;
  bucket jsonb;
  part uuid[];
  recorded uuid[];
  answer jsonb := '[]'::jsonb;
  next_step integer;
  step integer := p_step;
  swiss_values jsonb;
  criteria text[];
begin
  if cardinality(p_ids) <= 1 then return jsonb_build_array(to_jsonb(p_ids)); end if;
  -- 0 = whole table; 1..4 = mini-table wins/rate, ratio, difference, for.
  -- Legacy tables spend whole-table difference/for before the pair-only H2H.
  if step = 1 and p_rule like 'swiss-v1:%' and p_rule not like '%h2h%' then step := 5; end if;
  if step = 1 and p_rule like 'swiss-v1:%' and cardinality(p_ids) <> 2 then step := 5; end if;
  if step = 1 and p_rule = 'diff-v1' and cardinality(p_ids) <> 2 then step := 5; end if;
  if step = 2 and p_rule <> 'h2h-ratio-v1' then step := 3; end if;
  if step >= 5 then
    select resolution.team_ids into recorded
    from public.stage_tie_resolutions resolution
    where resolution.stage_id = p_stage_id and resolution.scope = 'group'
      and resolution.group_no is not distinct from p_group
      and resolution.team_set = array(select id from unnest(p_ids) id order by id);
    if recorded is not null then
      select jsonb_agg(jsonb_build_array(id) order by ord) into answer
      from unnest(recorded) with ordinality item(id,ord);
      return answer;
    end if;
    return jsonb_build_array(to_jsonb(p_ids));
  end if;
  swiss_values := private.score_swiss_values_v1(p_results,p_rule);
  criteria := string_to_array(split_part(substr(p_rule,10),';',1),'.');
  with lines as (
    select id,
      count(r) filter (where r->>'winner'=id::text)::integer as won,
      count(r)::integer as played,
      coalesce(sum(case when r->>'a'=id::text then (r->>'sa')::integer else (r->>'sb')::integer end),0) as pf,
      coalesce(sum(case when r->>'a'=id::text then (r->>'sb')::integer else (r->>'sa')::integer end),0) as pa
    from unnest(p_ids) id left join jsonb_array_elements(p_results) r
      on (r->>'a'=id::text or r->>'b'=id::text)
      and (step=0 or ((r->>'a')::uuid=any(p_ids) and (r->>'b')::uuid=any(p_ids)))
    group by id
  ), enriched as (
    select *,array(select case c when 'pd' then pf-pa when 'pf' then pf when 'pr' then case when pa=0 then 'Infinity'::numeric else pf::numeric/pa end else coalesce((swiss_values->id::text->>c)::numeric,0) end from unnest(criteria) c where c<>'h2h') as swiss_order from lines
  ), ordered as (
    select *, dense_rank() over (order by
      case when step=0 then won when step=1 then won::numeric/nullif(played,0) end desc nulls last,
      case when step=0 and p_rule like 'swiss-v1:%' then swiss_order end desc,
      case when step=0 and p_rule='diff-v1' or step=3 then pf-pa end desc,
      case when step=0 and p_rule='diff-v1' or step=4 then pf end desc,
      case when step=2 then pa=0 end desc,
      case when step=2 then pf::numeric/nullif(pa,0) end desc nulls last) as band
    from enriched
  ), grouped as (
    select band,jsonb_agg(id order by id) as ids from ordered group by band
  ) select jsonb_agg(ids order by band) into buckets from grouped;
  if jsonb_array_length(buckets)=1 then
    next_step := case when step=0 then 1 when p_rule='diff-v1' or p_rule like 'swiss-v1:%' then 5 else step+1 end;
    return private.score_rank_block_v1(p_stage_id,p_group,p_ids,p_results,p_rule,next_step);
  end if;
  for bucket in select value from jsonb_array_elements(buckets) loop
    select array_agg(value::uuid) into part from jsonb_array_elements_text(bucket);
    answer := answer || private.score_rank_block_v1(p_stage_id,p_group,part,p_results,p_rule,
      case when (p_rule='diff-v1' or p_rule like 'swiss-v1:%') and step=1 then 5 else 1 end);
  end loop;
  return answer;
end;
$$;

-- A stage's complete order, with group/rank seats and cross-group lines. The
-- local graph is still the authority for decided elimination outcomes.
create function private.score_stage_ranking_v1(
  p_stage_id uuid, p_target_id uuid, p_score_a integer, p_score_b integer,
  p_end_scores jsonb, p_status public.match_status
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  stage public.stages%rowtype;
  resolved jsonb;
  results jsonb;
  ranking jsonb := '[]'::jsonb;
  grouped record;
  blocks jsonb;
  block jsonb;
  member jsonb;
  line jsonb;
  position integer;
  rule text;
begin
  select * into stage from public.stages where id=p_stage_id;
  resolved := private.atomic_score_stage_resolve_v1(p_stage_id,p_target_id,p_score_a,p_score_b,p_end_scores,p_status);
  if resolved->'ok' is distinct from 'true'::jsonb then return jsonb_build_object('ok',false,'code','unsupported_graph'); end if;
  -- Reopening a source after advancement cannot leave a stale submitted roster.
  if exists (
    select 1 from public.matches m
    where m.stage_id=p_stage_id
      and resolved->'outcomes'->m.match_key->>'winner' is null
      -- The reset's second game is void after a winners-bracket champion win.
      and not (m.match_key='de:gf:2'
        and resolved#>>'{outcomes,de:gf:1,winner}' is not null
        and exists(select 1 from jsonb_array_elements(resolved->'rows') r
          where r->>'match_id'=m.id::text and r->'new_a'='null'::jsonb and r->'new_b'='null'::jsonb))
  ) then return jsonb_build_object('ok',false,'code','advancement_incomplete'); end if;
  if stage.format='swiss' and (select coalesce(max(round_no),0) from public.matches where stage_id=p_stage_id)
    < coalesce((stage.config->>'roundCount')::integer,1) then
    return jsonb_build_object('ok',false,'code','advancement_incomplete');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('key',m.match_key,'round',m.round_no,
    'a',m.team_a_id,'b',m.team_b_id,
    'sa',coalesce(case when m.id=p_target_id then p_score_a else m.score_a end,0),
    'sb',coalesce(case when m.id=p_target_id then p_score_b else m.score_b end,0),
    'winner',resolved->'outcomes'->m.match_key->'winner',
    'loser',resolved->'outcomes'->m.match_key->'loser') order by m.match_key),'[]'::jsonb)
  into results from public.matches m where m.stage_id=p_stage_id
    and resolved->'outcomes'->m.match_key->>'winner' is not null;
  rule := coalesce(stage.config->>'tiebreakRule','diff-v1');
  if stage.format in ('round_robin','swiss') then
    for grouped in select group_no, array_agg(team_id order by team_id) ids
      from public.stage_entries where stage_id=p_stage_id group by group_no order by group_no
    loop
      blocks := private.score_rank_block_v1(p_stage_id,grouped.group_no,grouped.ids,results,rule,0);
      position := 1;
      for block in select value from jsonb_array_elements(blocks) loop
        for member in select value from jsonb_array_elements(block) loop
          select jsonb_build_object('won',count(*) filter(where r->>'winner'=member#>>'{}'),
            'played',count(*),'pf',coalesce(sum(case when r->'a'=member then (r->>'sa')::integer else (r->>'sb')::integer end),0),
            'pa',coalesce(sum(case when r->'a'=member then (r->>'sb')::integer else (r->>'sa')::integer end),0))
          into line from jsonb_array_elements(results) r where r->'a'=member or r->'b'=member;
          ranking := ranking || jsonb_build_array(line || jsonb_build_object('team_id',member,'group',grouped.group_no,'rank',position,'tied',jsonb_array_length(block)>1));
        end loop;
        position := position + jsonb_array_length(block);
      end loop;
    end loop;
  else
    -- Read official places from the resolved graph, normalizing each GDE
    -- group to the same local double-elimination key namespace as the engine.
    with normalized as (
      select r,case when r->>'key' like 'gde:%' then substring(r->>'key' from '^gde:g([0-9]+):')::integer end as grp,
        case when r->>'key' ~ '^gde:g[0-9]+:pl:' then regexp_replace(r->>'key','^gde:g[0-9]+:pl:','pl:de:')
          when r->>'key' like 'gde:%' then regexp_replace(r->>'key','^gde:g[0-9]+:','de:') else r->>'key' end as key
      from jsonb_array_elements(results) r
    ), championship_keys as (
      select grp,
        max(key) filter(where key ~ '^de:gf:[12]$') as gf,
        (array_agg(key order by substring(key from ':r([0-9]+):')::integer desc)
          filter(where key ~ '^de:wb:r[0-9]+:m1$'))[1] as wb,
        (array_agg(key order by substring(key from ':r([0-9]+):')::integer desc)
          filter(where key ~ '^de:lb:r[0-9]+:m1$'))[1] as lb,
        (array_agg(key order by substring(key from ':r([0-9]+):')::integer desc)
          filter(where key ~ '^se:r[0-9]+:m1$'))[1] as se
      from normalized group by grp
    ), championship as (
      select n.r->>'winner' as id,1 as place from championship_keys c join normalized n
        on n.grp is not distinct from c.grp and n.key=coalesce(c.gf,c.wb,c.se)
      union all
      select case when c.gf is null and c.lb is not null then n.r->>'winner' else n.r->>'loser' end,2
        from championship_keys c join normalized n on n.grp is not distinct from c.grp
          and n.key=coalesce(c.gf,c.lb,c.wb,c.se)
    ), eliminated as (
      select n.*,substring(key from ':r([0-9]+):')::integer as elimination_round
      from normalized n join championship_keys c on n.grp is not distinct from c.grp
      where n.r->>'loser' is not null and (key ~ '^de:lb:r' or (key ~ '^se:r' and key<>c.se))
    ), band_sizes as (
      select grp,elimination_round,count(*)::integer as size from eliminated group by grp,elimination_round
    ), bands as (
      select *,3+coalesce(sum(size) over(partition by grp order by elimination_round desc rows between unbounded preceding and 1 preceding),0)::integer as first
      from band_sizes
    ), band_members as (
      select e.r->>'loser' as id,b.*,b.first+b.size-1 as last from eliminated e join bands b
        on e.grp is not distinct from b.grp and e.elimination_round=b.elimination_round
    ), playoff_pairs as (
      select n.*,substring(key from 'p([0-9]+)-')::integer as first,
        substring(key from '-([0-9]+)')::integer as last
      from normalized n where key ~ '^pl:(de:)?p[0-9]+-[0-9]+(:[ft])?$'
    ), explicit_places as (
      select r->>'winner' as id,case when key ~ ':t$' then first+2 else first end as place from playoff_pairs
      union all
      select r->>'loser',case when key ~ ':f$' then first+1 when key ~ ':t$' then first+3 else last end from playoff_pairs
      union all
      -- A three-member band uses one semifinal; its loser is the last place.
      select n.r->>'loser',b.first+2 from normalized n join bands b on n.grp is not distinct from b.grp
        and b.size=3 and n.key=format('pl:de:p%s-%s:s1',b.first,b.first+2)
      union all
      -- Seven entrants: the only classification semifinal loser is seventh.
      select n.r->>'loser',7 from normalized n where n.key='pl:p5-8:s1'
        and not exists(select 1 from normalized x where x.grp is not distinct from n.grp and x.key='pl:p7-8')
    ), raw_places as (
      select * from championship
      union all
      select id,place from explicit_places where place<=coalesce((stage.config->>'placementScope')::integer,2)
        or (place<=8 and coalesce((stage.config->>'placementScope')::integer,2)>=5)
      union all
      select id,first from band_members b where first<=coalesce((stage.config->>'placementScope')::integer,2)
        and (stage.config->>'tieMode'='tie'
          or ((stage.config->>'placementRule'='band' or stage.format='group_double_elim') and size=1)
          or (stage.format='single_elim' and size=1 and not exists(select 1 from explicit_places x where x.id=b.id)))
    ), placements as (
      select id,min(place) as place from raw_places where id is not null group by id
    ), lines as (
      select e.team_id,e.group_no,e.seed_in_stage,t.team_no,
        -- Scope 1 still ranks the runner-up immediately after the champion.
        p.place,
        max(el.elimination_round) as eliminated,
        count(n.r)::integer as played,
        count(n.r) filter(where n.r->>'winner'=e.team_id::text)::integer as won,
        coalesce(sum(case when n.r->>'a'=e.team_id::text then (n.r->>'sa')::integer else (n.r->>'sb')::integer end),0) as pf,
        coalesce(sum(case when n.r->>'a'=e.team_id::text then (n.r->>'sb')::integer else (n.r->>'sa')::integer end),0) as pa
      from public.stage_entries e join public.teams t on t.id=e.team_id
      left join placements p on p.id=e.team_id::text
      left join eliminated el on el.r->>'loser'=e.team_id::text
      left join normalized n on n.r->>'a'=e.team_id::text or n.r->>'b'=e.team_id::text
      where e.stage_id=p_stage_id group by e.team_id,e.group_no,e.seed_in_stage,t.team_no,p.place
    ), ordered as (
      select *,row_number() over(partition by group_no order by place nulls last,eliminated desc nulls last,seed_in_stage nulls last,team_no,team_id) as ordinal from lines
    ) select coalesce(jsonb_agg(jsonb_build_object('team_id',team_id,'group',group_no,
      'rank',case when coalesce(stage.config->>'advanceCount','0')::integer=(select count(*) from public.stage_entries where stage_id=p_stage_id)
          or stage.config ? 'groupAdvanceCounts' then ordinal else coalesce(place,ordinal) end,
      'tied',false,'won',won,'played',played,'pf',pf,'pa',pa) order by ordinal,group_no),'[]'::jsonb)
    into ranking from ordered;
  end if;
  return jsonb_build_object('ok',true,'ranking',ranking);
end;
$$;

-- Apply organiser adjustments after choosing qualifiers, for both automatic
-- qualification and validation of a submitted manual choice.
create function private.score_advancement_overrides_v1(p_stage_id uuid,p_qualified jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  taken jsonb := p_qualified;
  group_row record;
  removed_so_far uuid[] := array[]::uuid[];
begin
  -- A disqualified/withdrawn team never silently returns after a score fix.
  for group_row in select * from public.stage_advancement_overrides where stage_id=p_stage_id order by created_at,team_id loop
    removed_so_far := array_append(removed_so_far,group_row.team_id);
    if exists(select 1 from jsonb_array_elements(taken) r where r->>'team_id'=group_row.team_id::text) then
      if exists(select 1 from jsonb_array_elements(taken) r where r->>'team_id'=group_row.replacement_team_id::text)
        or group_row.replacement_team_id=any(removed_so_far) then
        return jsonb_build_object('ok',false,'code','advancement_tie');
      end if;
      select jsonb_agg(case when r->>'team_id'=group_row.team_id::text then jsonb_set(r,'{team_id}',to_jsonb(group_row.replacement_team_id)) else r end order by ord)
      into taken from jsonb_array_elements(taken) with ordinality elements(r,ord);
    end if;
  end loop;
  return jsonb_build_object('ok',true,'qualified',taken);
end;
$$;

-- Formal qualifiers, retaining their group/rank seat. Never use UUID ordering
-- to settle a tie at the cut. Cross-group manual places remain an owner choice.
create function private.score_qualifiers_v1(p_stage_id uuid,p_ranking jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  cfg jsonb;
  groups integer;
  wanted integer;
  taken jsonb := '[]'::jsonb;
  extra integer;
  group_row record;
  contested integer;
  next_rank integer;
  contenders jsonb := '[]'::jsonb;
  tier jsonb;
  ordered_contenders jsonb;
  cut_band integer;
  recorded uuid[];
  adjusted jsonb;
  guaranteed jsonb;
  eligible jsonb := '[]'::jsonb;
  candidate jsonb;
begin
  select config into cfg from public.stages where id=p_stage_id;
  groups := coalesce((cfg->>'groupCount')::integer,1);
  wanted := (cfg->>'advanceCount')::integer;
  if wanted is null or wanted<1 or groups<1 or jsonb_array_length(p_ranking)=0 then
    return jsonb_build_object('ok',false,'code','advancement_incomplete');
  end if;
  for group_row in select distinct (value->>'group')::integer as no from jsonb_array_elements(p_ranking) loop
    next_rank := coalesce((cfg->'groupAdvanceCounts'->>(coalesce(group_row.no,1)-1))::integer,wanted/groups);
    contested := case when cfg->'groupAdvanceCounts'->>(coalesce(group_row.no,1)-1) is not null then 0 else wanted%groups end;
    -- markAdvancement: only a whole rank cluster inside the guarantee is through.
    with clustered as (
      select r,(r->>'rank')::integer as rank,
        count(*) over(partition by r->>'rank') as cluster_size
      from jsonb_array_elements(p_ranking) r
      where (r->>'group')::integer is not distinct from group_row.no
    ) select
      taken || coalesce(jsonb_agg(r order by rank) filter(where rank+cluster_size-1<=next_rank),'[]'::jsonb),
      contenders || coalesce(jsonb_agg(r order by rank) filter(where rank+cluster_size-1>next_rank
        and rank<=greatest(next_rank+contested,next_rank)),'[]'::jsonb)
    into taken,contenders from clustered;
  end loop;
  extra := wanted-jsonb_array_length(taken);
  if extra>0 then
    if cfg->>'crossGroupRule' is distinct from 'stats-v1' then
      -- Expose markAdvancement's whole-cluster plan. Keep the original team
      -- identity as well as its adjusted occupant, so a replacement cannot
      -- hide the loss of eligibility of the submitted manual choice.
      adjusted := private.score_advancement_overrides_v1(p_stage_id,taken);
      if adjusted->'ok' is distinct from 'true'::jsonb then return adjusted; end if;
      guaranteed := adjusted->'qualified';
      for candidate in select value from jsonb_array_elements(contenders) loop
        adjusted := private.score_advancement_overrides_v1(p_stage_id,taken || jsonb_build_array(candidate));
        if adjusted->'ok'='true'::jsonb then
          eligible := eligible || jsonb_build_array(candidate || jsonb_build_object(
            'effective_team_id',adjusted->'qualified'->-1->'team_id'));
        end if;
      end loop;
      return jsonb_build_object('ok',false,'code','advancement_tie',
        'guaranteed',taken,'qualified',guaranteed,'contenders',eligible,'open_places',extra);
    end if;
    while extra>0 and jsonb_array_length(contenders)>0 loop
      -- awardContestedPlaces: the lowest rank among group heads goes first.
      select min((r->>'rank')::integer) into next_rank from jsonb_array_elements(contenders) r;
      select jsonb_agg(r) into tier from jsonb_array_elements(contenders) r where (r->>'rank')::integer=next_rank;
      -- A same-group block stops this entire tier if it cannot fit; a
      -- cross-group resolution must never split that unresolved local block.
      if exists(select 1 from jsonb_array_elements(tier) r group by r->'group' having count(*)>1)
        and jsonb_array_length(tier)>extra then
        return jsonb_build_object('ok',false,'code','advancement_tie');
      end if;
      if jsonb_array_length(tier)>extra then
        -- Compare rates and per-match statistics only within a single-head tier.
        with ordered as (
          select r,dense_rank() over(order by
            (r->>'won')::numeric/nullif((r->>'played')::numeric,0) desc nulls last,
            case when cfg->>'tiebreakRule'='h2h-ratio-v1' then (r->>'pa')::numeric=0 end desc,
            case when cfg->>'tiebreakRule'='h2h-ratio-v1' then (r->>'pf')::numeric/nullif((r->>'pa')::numeric,0) end desc nulls last,
            ((r->>'pf')::numeric-(r->>'pa')::numeric)/nullif((r->>'played')::numeric,0) desc nulls last,
            (r->>'pf')::numeric/nullif((r->>'played')::numeric,0) desc nulls last) band
          from jsonb_array_elements(tier) r
        ) select coalesce(jsonb_agg(jsonb_build_object('row',r,'band',band) order by band),'[]'::jsonb)
          into ordered_contenders from ordered;
        cut_band := (ordered_contenders->(extra-1)->>'band')::integer;
        select coalesce(jsonb_agg(r->'row' order by (r->>'band')::integer),'[]'::jsonb)
          into tier from jsonb_array_elements(ordered_contenders) r where (r->>'band')::integer<=cut_band;
        if jsonb_array_length(tier)<>extra then
          select resolution.team_ids into recorded from public.stage_tie_resolutions resolution
            where resolution.stage_id=p_stage_id and resolution.scope='cross_group' and resolution.group_no is null
              and resolution.team_set=array(select (r->'row'->>'team_id')::uuid
                from jsonb_array_elements(ordered_contenders) r where (r->>'band')::integer=cut_band order by (r->'row'->>'team_id')::uuid);
          if recorded is null then return jsonb_build_object('ok',false,'code','advancement_tie'); end if;
          select coalesce(jsonb_agg(r->'row' order by (r->>'band')::integer,
            array_position(recorded,(r->'row'->>'team_id')::uuid)),'[]'::jsonb)
          into tier from (
            select r from jsonb_array_elements(ordered_contenders) r where (r->>'band')::integer<=cut_band
            order by (r->>'band')::integer,array_position(recorded,(r->'row'->>'team_id')::uuid) limit extra
          ) selected;
          if jsonb_array_length(tier)<>extra then return jsonb_build_object('ok',false,'code','advancement_tie'); end if;
        end if;
      end if;
      taken := taken || tier;
      extra := extra-jsonb_array_length(tier);
      select coalesce(jsonb_agg(r),'[]'::jsonb) into contenders from jsonb_array_elements(contenders) r
        where not exists(select 1 from jsonb_array_elements(tier) t where t->>'team_id'=r->>'team_id');
    end loop;
  end if;
  if jsonb_array_length(taken)<>wanted then return jsonb_build_object('ok',false,'code','advancement_tie'); end if;
  return private.score_advancement_overrides_v1(p_stage_id,taken);
end;
$$;

-- Preserve the submitted draw: replace occupants of source group/rank seats,
-- rather than drawing again or changing printed court/time assignments.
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
  if swaps='{}'::jsonb then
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
  return jsonb_build_object('ok',true,'rows',all_rows,'entries',entries,'draws',draws);
end;
$$;


create or replace function public.correct_match_score_v1(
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
  next_score_a integer;
  next_score_b integer;
  next_end_scores jsonb;
  next_status public.match_status;
  target public.matches%rowtype;
  stage_row public.stages%rowtype;
  revision bigint;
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
  if p_expected_revision is null or p_expected_revision < 0
     or p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or not private.atomic_score_closed_keys_v1(p_payload, array['version','target'])
     or private.atomic_score_int_v1(p_payload -> 'version') <> 1
     or not private.atomic_score_closed_keys_v1(p_payload -> 'target', array['expected','next'])
     or not private.atomic_score_closed_keys_v1(p_payload #> '{target,expected}', array[
       'id','tournament_id','division_id','stage_id','match_key','team_a_id','team_b_id',
       'score_a','score_b','end_scores','status'])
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
  if revision is distinct from p_expected_revision then
    return pg_catalog.jsonb_build_object('version',1,'ok',false,'code','stale_revision');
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
  where id = target_id and tournament_id = p_tournament_id;
  if not found
     or target.division_id is distinct from expected_division_id
     or target.stage_id is distinct from expected_stage_id
     or target.match_key is distinct from expected_match_key
     or target.team_a_id is distinct from expected_team_a
     or target.team_b_id is distinct from expected_team_b
     or target.score_a is distinct from expected_score_a
     or target.score_b is distinct from expected_score_b
     or target.end_scores is distinct from expected_end_scores
     or target.status is distinct from expected_status then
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
  if pg_catalog.jsonb_array_length(changed) > 1024 then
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
    and match.status is not distinct from target.status;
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
      and match.end_scores is null and match.status = 'pending';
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
  if revision <> p_expected_revision + 1 then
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
revoke all on function private.score_swiss_values_v1(jsonb,text) from public,anon,authenticated,service_role;

revoke all on function private.score_rank_block_v1(uuid,integer,uuid[],jsonb,text,integer) from public,anon,authenticated,service_role;

revoke all on function private.score_stage_ranking_v1(uuid,uuid,integer,integer,jsonb,public.match_status) from public,anon,authenticated,service_role;

revoke all on function private.score_advancement_overrides_v1(uuid,jsonb) from public,anon,authenticated,service_role;

revoke all on function private.score_qualifiers_v1(uuid,jsonb) from public,anon,authenticated,service_role;

revoke all on function private.atomic_score_stage_resolve_v1(uuid,uuid,integer,integer,jsonb,public.match_status,jsonb) from public,anon,authenticated,service_role;

reset lock_timeout;
notify pgrst, 'reload schema';
