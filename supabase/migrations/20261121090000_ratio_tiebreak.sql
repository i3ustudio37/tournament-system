-- M43: whole-table ratio for round-robin, preserving the existing contracts.
set lock_timeout = '5s';

create or replace function private.score_rank_block_v2(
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
begin
  if cardinality(p_ids) <= 1 then return jsonb_build_array(to_jsonb(p_ids)); end if;
  -- 0 = whole table; 1..4 = mini-table wins/rate, ratio, difference, for.
  -- Legacy tables spend whole-table difference/for before the pair-only H2H.
  if step > 0 and p_rule = 'ratio-v1' then step := 5; end if;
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
      case when p_rule='ratio-v1' then (select count(*) from lines other
        where other.pa>0 and other.pf::numeric*lines.pa>lines.pf::numeric*other.pa) end as ratio_order,
      array(select case c when 'pd' then pf-pa when 'pf' then pf when 'pr' then case when pa=0 then 'Infinity'::numeric else pf::numeric/pa end else coalesce((swiss_values->id::text->>c)::numeric,0) end from unnest(criteria) c where c<>'h2h') as swiss_order from lines
  ), ordered as (
    select *, dense_rank() over (order by
      case when step=0 then case when p_allow_draws then 3*won+drawn else won end
        when step=1 then (case when p_allow_draws then 3*won+drawn else won end)::numeric/nullif(played,0) end desc nulls last,
      case when step=0 and p_rule='ratio-v1' then pa=0 end desc,
      case when step=0 and p_rule='ratio-v1' then ratio_order end asc,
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
    next_step := case when p_rule='ratio-v1' then 5 when step=0 then 1 when p_rule='diff-v1' or p_rule like 'swiss-v1:%' then 5 else step+1 end;
    return private.score_rank_block_v2(p_stage_id,p_group,p_ids,p_results,p_rule,next_step,p_allow_draws);
  end if;
  for bucket in select value from jsonb_array_elements(buckets) loop
    select array_agg(value::uuid) into part from jsonb_array_elements_text(bucket);
    answer := answer || private.score_rank_block_v2(p_stage_id,p_group,part,p_results,p_rule,
      case when p_rule='ratio-v1' then 5 when (p_rule='diff-v1' or p_rule like 'swiss-v1:%') and step=1 then 5 else 1 end,p_allow_draws);
  end loop;
  return answer;
end;
$$;

create or replace function private.score_qualifiers_v1(p_stage_id uuid,p_ranking jsonb)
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
            case when private.stage_allows_draws_v1((select format::text from public.stages where id=p_stage_id),cfg)
              then (r->>'points')::numeric/nullif((r->>'played')::numeric,0) end desc nulls last,
            (r->>'won')::numeric/nullif((r->>'played')::numeric,0) desc nulls last,
            case when cfg->>'tiebreakRule' in ('h2h-ratio-v1','ratio-v1') then (r->>'pa')::numeric=0 end desc,
            case when cfg->>'tiebreakRule' in ('h2h-ratio-v1','ratio-v1') then (r->>'pf')::numeric/nullif((r->>'pa')::numeric,0) end desc nulls last,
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
  -- swiss-v1 string (src/lib/engine/swiss-ranking.ts, same grammar and the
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
        if v_rule !~ '^swiss-v1:(ow|owc1|owm|oow|bow|prog|pd|pr|pf|h2h)(\.(ow|owc1|owm|oow|bow|prog|pd|pr|pf|h2h)){0,5};self=(zero|virtual);opp=(full|half|none)$' then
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

revoke all on function private.score_rank_block_v2(uuid,integer,uuid[],jsonb,text,integer,boolean) from public, anon, authenticated, service_role;
revoke all on function private.score_qualifiers_v1(uuid,jsonb) from public, anon, authenticated, service_role;
revoke all on function private.stage_tiebreak_config_valid_v1(text, jsonb, boolean) from public, anon, authenticated, service_role;

reset lock_timeout;
