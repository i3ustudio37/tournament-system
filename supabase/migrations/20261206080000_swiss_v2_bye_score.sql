-- #579: V2 Swiss standings derive bye scores from the stage goal and resolved winner.

create or replace function private.stage_tiebreak_config_valid_v1(
  p_format text,
  p_config jsonb,
  p_is_last_stage boolean
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_rule text;
  v_codes text[];
begin
  if p_config is null or pg_catalog.jsonb_typeof(p_config) <> 'object' then
    return true;
  end if;

  -- #67: round-robin accepts its named rules; Swiss takes diff-v1 or a
  -- swiss-v1 or swiss-v2 string (src/lib/engine/swiss-ranking.ts, same grammar and the
  -- same case table swiss-rule.cases.json); every other format takes none.
  if p_config ? 'tiebreakRule' then
    if pg_catalog.jsonb_typeof(p_config -> 'tiebreakRule') <> 'string' then
      return false;
    end if;
    v_rule := p_config ->> 'tiebreakRule';
    if p_format = 'round_robin' then
      if v_rule not in ('diff-v1', 'h2h-ratio-v1', 'h2h-diff-v1', 'ratio-v1') then
        return false;
      end if;
    elsif p_format = 'swiss' then
      if v_rule <> 'diff-v1' then
        if v_rule !~ '^swiss-v[12]:(ow|owc1|owm|oow|bow|prog|pd|pr|pf|h2h)(\.(ow|owc1|owm|oow|bow|prog|pd|pr|pf|h2h)){0,5};self=(zero|virtual);opp=(full|half|none)$' then
          return false;
        end if;
        v_codes := pg_catalog.string_to_array(
          pg_catalog.split_part(pg_catalog.substr(v_rule, 10), ';', 1), '.'
        );
        -- No repeats, and head-to-head only last.
        if (select pg_catalog.count(distinct code) from pg_catalog.unnest(v_codes) as code)
             <> pg_catalog.cardinality(v_codes)
           or v_rule ~ 'h2h\.' then
          return false;
        end if;
      end if;
    else
      return false;
    end if;
  end if;

  if p_config ? 'crossGroupRule' and (
       p_format is null
       or p_format not in ('round_robin', 'group_double_elim')
       or pg_catalog.jsonb_typeof(p_config -> 'crossGroupRule') <> 'string'
       or p_config ->> 'crossGroupRule' not in ('manual', 'stats-v1')
     ) then
    return false;
  end if;

  if p_config ? 'finalRankingRule' and (
       p_is_last_stage is false
       or pg_catalog.jsonb_typeof(p_config -> 'finalRankingRule') <> 'string'
       or p_config ->> 'finalRankingRule' not in ('scope-only', 'bands-v1')
     ) then
    return false;
  end if;

  return true;
end;
$$;

create or replace function private.score_swiss_bye_results_v1(
  p_format text, p_config jsonb, p_results jsonb
) returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  target integer;
  bye_against integer;
  scored jsonb;
begin
  if p_format is distinct from 'swiss'
     or coalesce(p_config->>'tiebreakRule','') not like 'swiss-v2:%'
     or not private.stage_tiebreak_config_valid_v1(p_format,p_config,null) then
    return p_results;
  end if;
  target := coalesce((p_config->>'pointsToWin')::integer,13);
  bye_against := target / 2 + 1;
  select coalesce(jsonb_agg(
    case
      when r->>'b' is null and r->>'winner'=r->>'a'
        then r || jsonb_build_object('sa',target,'sb',bye_against)
      when r->>'a' is null and r->>'winner'=r->>'b'
        then r || jsonb_build_object('sa',bye_against,'sb',target)
      else r
    end order by ord), '[]'::jsonb)
  into scored
  from jsonb_array_elements(p_results) with ordinality as item(r,ord);
  return scored;
end;
$$;

alter function private.score_swiss_bye_results_v1(text,jsonb,jsonb) owner to postgres;
revoke all on function private.score_swiss_bye_results_v1(text,jsonb,jsonb)
  from public, anon, authenticated, service_role;

create or replace function private.score_stage_ranking_v1(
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
  resolved := private.atomic_score_stage_plan_v1(p_stage_id,p_target_id,p_score_a,p_score_b,p_end_scores,p_status,'{}'::jsonb,true);
  if resolved->'ok' is distinct from 'true'::jsonb then return jsonb_build_object('ok',false,'code','unsupported_graph'); end if;
  -- Reopening a source after advancement cannot leave a stale submitted roster.
  if exists (
    select 1 from public.matches m
    where m.stage_id=p_stage_id
      and resolved->'outcomes'->m.match_key->>'winner' is null
      and resolved->'outcomes'->m.match_key->>'draw' is distinct from 'true'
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
    'loser',resolved->'outcomes'->m.match_key->'loser',
    'draw',resolved->'outcomes'->m.match_key->'draw') order by m.match_key),'[]'::jsonb)
  into results from public.matches m where m.stage_id=p_stage_id
    and (resolved->'outcomes'->m.match_key->>'winner' is not null
      or resolved->'outcomes'->m.match_key->>'draw'='true');
  results := private.score_swiss_bye_results_v1(stage.format::text,stage.config,results);
  rule := coalesce(stage.config->>'tiebreakRule','diff-v1');
  if stage.format in ('round_robin','swiss') then
    for grouped in select group_no, array_agg(team_id order by team_id) ids
      from public.stage_entries where stage_id=p_stage_id group by group_no order by group_no
    loop
      blocks := private.score_rank_block_v2(p_stage_id,grouped.group_no,grouped.ids,results,rule,0,
        private.stage_allows_draws_v1(stage.format::text,stage.config));
      position := 1;
      for block in select value from jsonb_array_elements(blocks) loop
        for member in select value from jsonb_array_elements(block) loop
          select jsonb_build_object('won',count(*) filter(where r->>'winner'=member#>>'{}'),
            'drawn',count(*) filter(where r->>'draw'='true'),
            'points',3*count(*) filter(where r->>'winner'=member#>>'{}') + count(*) filter(where r->>'draw'='true'),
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

create or replace function private.score_stage_results_v1(p_stage_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  stage public.stages%rowtype;
  resolved jsonb;
  results jsonb;
begin
  resolved := private.atomic_score_stage_plan_v1(p_stage_id,null,null,null,null,null,'{}'::jsonb,true);
  if resolved->'ok' is distinct from 'true'::jsonb then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('key',m.match_key,'round',m.round_no,
    'a',m.team_a_id,'b',m.team_b_id,
    'sa',coalesce(m.score_a,0),
    'sb',coalesce(m.score_b,0),
    'winner',resolved->'outcomes'->m.match_key->'winner',
    'loser',resolved->'outcomes'->m.match_key->'loser',
    'draw',resolved->'outcomes'->m.match_key->'draw') order by m.match_key),'[]'::jsonb)
  into results from public.matches m where m.stage_id=p_stage_id
    and (resolved->'outcomes'->m.match_key->>'winner' is not null
      or resolved->'outcomes'->m.match_key->>'draw'='true');
  select * into stage from public.stages where id=p_stage_id;
  return private.score_swiss_bye_results_v1(stage.format::text,stage.config,results);
end;
$$;

create or replace function private.score_rank_block_auto_v1(
  p_stage_id uuid, p_group integer, p_ids uuid[], p_results jsonb,
  p_rule text, p_step integer default 0, p_allow_draws boolean default false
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
  swiss_v2 boolean := p_rule like 'swiss-v2:%' and private.stage_tiebreak_config_valid_v1(
    'swiss',jsonb_build_object('tiebreakRule',p_rule),null);
  swiss boolean := p_rule like 'swiss-v1:%' or swiss_v2;
  pair_winner uuid;
begin
  if cardinality(p_ids) <= 1 then return jsonb_build_array(to_jsonb(p_ids)); end if;
  -- 0 = whole table; 1..4 = mini-table wins/rate, ratio, difference, for.
  -- Legacy tables spend whole-table difference/for before the pair-only H2H.
  if step > 0 and p_rule = 'ratio-v1' then step := 5; end if;
  if step = 1 and swiss and p_rule not like '%h2h%' then step := 5; end if;
  if step = 1 and swiss and cardinality(p_ids) <> 2 then step := 5; end if;
  if step = 1 and p_rule = 'diff-v1' and cardinality(p_ids) <> 2 then step := 5; end if;
  if step = 2 and p_rule <> 'h2h-ratio-v1' then step := 3; end if;
  if step = 1 and swiss_v2 then
    -- A Swiss pair only splits when every actual meeting has the same winner.
    select (min(r->>'winner'))::uuid into pair_winner
    from jsonb_array_elements(p_results) r
    where (r->>'a')::uuid=any(p_ids) and (r->>'b')::uuid=any(p_ids)
    having count(*)=count(r->>'winner') and count(distinct r->>'winner')=1;
    if pair_winner is not null then
      return jsonb_build_array(jsonb_build_array(pair_winner),
        jsonb_build_array((array_remove(p_ids,pair_winner))[1]));
    end if;
    step := 5;
  end if;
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
      count(r) filter (where r->>'draw'='true')::integer as drawn,
      coalesce(sum(case when r->>'a'=id::text then (r->>'sa')::integer else (r->>'sb')::integer end),0) as pf,
      coalesce(sum(case when r->>'a'=id::text then (r->>'sb')::integer else (r->>'sa')::integer end),0) as pa
    from unnest(p_ids) id left join jsonb_array_elements(p_results) r
      on (r->>'a'=id::text or r->>'b'=id::text)
      and (step=0 or ((r->>'a')::uuid=any(p_ids) and (r->>'b')::uuid=any(p_ids)))
    group by id
  ), enriched as (
    select *,
      -- Count strictly greater ratios using exact integer cross-products.
      case when p_rule='ratio-v1' or swiss_v2 and 'pr'=any(criteria) then
        (select count(*) from lines other
          where other.pa>0 and other.pf::numeric*lines.pa>lines.pf::numeric*other.pa)
      end as ratio_order
    from lines
  ), swiss_keys as (
    select *,
      array(select case c when 'pd' then pf-pa when 'pf' then pf when 'pr' then case
        when swiss_v2 then case when pa=0 then 0 else -1-ratio_order end::numeric
        when pa=0 then 'Infinity'::numeric
        else pf::numeric/pa end else coalesce((swiss_values->id::text->>c)::numeric,0) end from unnest(criteria) c where c<>'h2h') as swiss_order from enriched
  ), ordered as (
    select *, dense_rank() over (order by
      case when step=0 and swiss_v2 then played>0 end desc,
      case when step=0 then case when p_allow_draws then 3*won+drawn else won end
        when step=1 then (case when p_allow_draws then 3*won+drawn else won end)::numeric/nullif(played,0) end desc nulls last,
      case when step=0 and p_rule='ratio-v1' then pa=0 end desc,
      case when step=0 and p_rule='ratio-v1' then ratio_order end asc,
      case when step=0 and swiss then swiss_order end desc,
      case when step=0 and p_rule='diff-v1' or step=3 then pf-pa end desc,
      case when step=0 and p_rule='diff-v1' or step=4 then pf end desc,
      case when step=2 then pa=0 end desc,
      case when step=2 then pf::numeric/nullif(pa,0) end desc nulls last) as band
    from swiss_keys
  ), grouped as (
    select band,jsonb_agg(id order by id) as ids from ordered group by band
  ) select jsonb_agg(ids order by band) into buckets from grouped;
  if jsonb_array_length(buckets)=1 then
    next_step := case when p_rule='ratio-v1' then 5 when step=0 then 1 when p_rule='diff-v1' or swiss then 5 else step+1 end;
    return private.score_rank_block_auto_v1(p_stage_id,p_group,p_ids,p_results,p_rule,next_step,p_allow_draws);
  end if;
  for bucket in select value from jsonb_array_elements(buckets) loop
    select array_agg(value::uuid) into part from jsonb_array_elements_text(bucket);
    answer := answer || private.score_rank_block_auto_v1(p_stage_id,p_group,part,p_results,p_rule,
      case when p_rule='ratio-v1' then 5 when (p_rule='diff-v1' or swiss) and step=1 then 5 else 1 end,p_allow_draws);
  end loop;
  return answer;
end;
$$;
