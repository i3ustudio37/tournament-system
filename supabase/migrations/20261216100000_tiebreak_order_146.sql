-- Item 146 T2: ordered tiebreakers and optional Swiss v3 bye scores.
-- Down: docs/rollback/tiebreak-order-146-down.sql
set lock_timeout = '5s';

do $tiebreak_order_146_precheck_failed$
declare
  mismatched text;
begin
  select string_agg(expected.signature, ', ' order by expected.signature) into mismatched
  from (values
      ('private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)', '07b2b43110fb8bae647576ddf10f38d2', false, 'i', '{postgres=X/postgres}'),
      ('private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean)', '554a3bddc46a227bc3ab5e48aa6f47dd', true, 'v', '{postgres=X/postgres}'),
      ('private.score_swiss_bye_results_v1(text,jsonb,jsonb)', 'cdf2e0e66025ad33369620318fde1b5c', false, 'i', '{postgres=X/postgres}'),
      ('private.score_qualifiers_v1(uuid,jsonb)', '0b496b8e7234de76ab0344d0336b49da', true, 'v', '{postgres=X/postgres}'),
      ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', '3d45bff43ef740cb061e5424bec14008', false, 'i', '{postgres=X/postgres}'),
      ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', '1c49c668f373838c0460c4820b96e9e0', true, 'v', '{postgres=X/postgres,authenticated=X/postgres}'),
      ('public.get_public_rules_v1(text)', '2118bef0a44ba37ad016bc7f7cf21855', true, 's', '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres}')
  ) as expected(signature, source_md5, security_definer, volatility, acl)
  left join pg_catalog.pg_proc as proc on proc.oid = pg_catalog.to_regprocedure(expected.signature)
  where (pg_catalog.md5(proc.prosrc), proc.prosecdef, proc.proconfig,
         pg_catalog.pg_get_userbyid(proc.proowner), proc.provolatile, proc.proacl)
    is distinct from
    (expected.source_md5, expected.security_definer, '{"search_path=\"\""}'::text[],
     'postgres'::name, expected.volatility::"char", expected.acl::aclitem[]);
  if mismatched is not null then
    raise exception using errcode = '55000', message = 'tiebreak_order_146_precheck_failed', detail = mismatched;
  end if;
end;
$tiebreak_order_146_precheck_failed$;

create function private.tiebreak_order_codes_v1(p_rule text)
returns text[] language plpgsql immutable set search_path = '' as $$
declare
  prefix text;
  codes text[];
begin
  if p_rule is null or char_length(p_rule) > 64 then return null; end if;

  if p_rule ~ '^rr-v1:((rpt|rpr|rpd|rpf|pr|pd|pf)(\.(rpt|rpr|rpd|rpf|pr|pd|pf)){0,6})?;end=(playoff|lot)(;from=(rel-ratio|rel-diff|ratio|diff))?$' then
    prefix := 'rr-v1:';
  elsif p_rule ~ '^swiss-v3:((ow|oow|pd|pr|pf)(\.(ow|oow|pd|pr|pf)){0,4})?;end=(playoff|lot)(;from=wc)?$' then
    prefix := 'swiss-v3:';
  else
    return null;
  end if;

  codes := string_to_array(split_part(substr(p_rule, char_length(prefix) + 1), ';', 1), '.');
  if (select count(distinct code) from unnest(codes) as code) <> cardinality(codes) then
    return null;
  end if;
  return codes;
end;
$$;

alter function private.tiebreak_order_codes_v1(text) owner to postgres;
revoke all on function private.tiebreak_order_codes_v1(text) from public, anon, authenticated, service_role;

create function private.score_swiss_fieldmin_values_v1(p_stage_id uuid, p_results jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with entries as (
    select team_id::text as id from public.stage_entries where stage_id = p_stage_id
  ), results as (
    select r->>'a' as a, r->>'b' as b, r->>'winner' as winner
    from jsonb_array_elements(p_results) as r
  ), opponents as (
    select a as id, b as opponent, winner from results where a is not null
    union all
    select b, a, winner from results where b is not null
  ), field as (
    select id from entries
    union
    select id from opponents
  ), wins as (
    select field.id, 2 * count(*) filter (where opponent.winner = field.id) as value
    from field left join opponents as opponent on opponent.id = field.id
    group by field.id
  ), minimum_wins as (
    select coalesce(min(value) filter (where id in (select id from entries)), min(value), 0) as value
    from wins
  ), bhn as (
    select team.id, coalesce(sum(case when match.id is null then 0
                                    when match.opponent is null then minimum_wins.value
                                    else coalesce(other.value, 0) end), 0) as value
    from wins as team
    cross join minimum_wins
    left join opponents as match on match.id = team.id
    left join wins as other on other.id = match.opponent
    group by team.id
  ), minimum_bhn as (
    select coalesce(min(value) filter (where id in (select id from entries)), min(value), 0) as value
    from bhn
  ), fbhn as (
    select team.id, coalesce(sum(case when match.id is null then 0
                                    when match.opponent is null then minimum_bhn.value
                                    else coalesce(other.value, 0) end), 0) as value
    from bhn as team
    cross join minimum_bhn
    left join opponents as match on match.id = team.id
    left join bhn as other on other.id = match.opponent
    group by team.id
  )
  select coalesce(jsonb_object_agg(bhn.id, jsonb_build_object('ow', bhn.value, 'oow', fbhn.value)), '{}'::jsonb)
  from bhn join fbhn using (id);
$$;

alter function private.score_swiss_fieldmin_values_v1(uuid,jsonb) owner to postgres;
revoke all on function private.score_swiss_fieldmin_values_v1(uuid,jsonb) from public, anon, authenticated, service_role;

create function private.score_rank_block_order_v1(
  p_stage_id uuid, p_group integer, p_ids uuid[], p_results jsonb,
  p_codes text[], p_step integer, p_allow_draws boolean, p_swiss_values jsonb
)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  criterion text := p_codes[p_step];
  related boolean := coalesce(criterion in ('rpt', 'rpr', 'rpd', 'rpf'), false);
  buckets jsonb;
  provisional boolean;
  bucket jsonb;
  part uuid[];
  recorded uuid[];
  answer jsonb := '[]'::jsonb;
begin
  if cardinality(p_ids) <= 1 then return jsonb_build_array(to_jsonb(p_ids)); end if;

  if p_step > cardinality(p_codes) then
    select resolution.team_ids into recorded
    from public.stage_tie_resolutions as resolution
    where resolution.stage_id = p_stage_id and resolution.scope = 'group'
      and resolution.group_no is not distinct from p_group
      and resolution.team_set = array(select id from unnest(p_ids) as id order by id);

    if recorded is not null then
      return (select jsonb_agg(jsonb_build_array(id) order by ord)
              from unnest(recorded) with ordinality as team(id, ord));
    end if;
    return jsonb_build_array(to_jsonb(p_ids));
  end if;

  with lines as (
    select id, count(r) as played,
      count(r) filter (where r->>'winner' = id::text) as won,
      count(r) filter (where r->>'draw' = 'true') as drawn,
      coalesce(sum(case when r->>'a' = id::text then (r->>'sa')::integer else (r->>'sb')::integer end), 0) as pf,
      coalesce(sum(case when r->>'a' = id::text then (r->>'sb')::integer else (r->>'sa')::integer end), 0) as pa
    from unnest(p_ids) as id
    left join jsonb_array_elements(p_results) as r on (r->>'a' = id::text or r->>'b' = id::text)
      and (not related or ((r->>'a')::uuid = any(p_ids) and (r->>'b')::uuid = any(p_ids)))
    group by id
  ), totals as (
    select *, case when p_allow_draws then 3 * won + drawn else won end as points from lines
  ), ordered as (
    select id, played, dense_rank() over (order by
      case when p_step = 0 then played > 0 end desc,
      case when p_step = 0 then points
        -- Exact fraction comparisons retain ties and avoid division by zero.
        when criterion = 'rpt' then -(select count(*) from totals as other
          where other.points::numeric * totals.played > totals.points::numeric * other.played)
        when criterion in ('pr', 'rpr') then case when pa = 0 then 0 else -1 -
          (select count(*) from totals as other
           where other.pa > 0 and other.pf::numeric * totals.pa > totals.pf::numeric * other.pa) end
        when criterion in ('pd', 'rpd') then pf - pa
        when criterion in ('pf', 'rpf') then pf
        when criterion in ('ow', 'oow') then coalesce((p_swiss_values->id::text->>criterion)::numeric, 0)
      end desc) as band
    from totals
  ), grouped as (
    select band, jsonb_agg(id order by id) as ids, bool_or(played = 0) as missing_meeting
    from ordered group by band
  )
  select jsonb_agg(ids order by band), related and bool_or(missing_meeting)
    into buckets, provisional
  from grouped;

  -- A team without a result in the mini-table leaves the entire block level.
  if provisional then return jsonb_build_array(to_jsonb(p_ids)); end if;
  if jsonb_array_length(buckets) = 1 then
    return private.score_rank_block_order_v1(
      p_stage_id, p_group, p_ids, p_results, p_codes, p_step + 1, p_allow_draws, p_swiss_values);
  end if;

  for bucket in select value from jsonb_array_elements(buckets) loop
    select array_agg(value::uuid order by ord) into part
    from jsonb_array_elements_text(bucket) with ordinality as team(value, ord);
    -- Only a strictly smaller block can restart the related-team comparisons.
    answer := answer || private.score_rank_block_order_v1(
      p_stage_id, p_group, part, p_results, p_codes,
      case when p_swiss_values is null then 1 else p_step + 1 end,
      p_allow_draws, p_swiss_values);
  end loop;
  return answer;
end;
$$;

alter function private.score_rank_block_order_v1(uuid,integer,uuid[],jsonb,text[],integer,boolean,jsonb) owner to postgres;
revoke all on function private.score_rank_block_order_v1(uuid,integer,uuid[],jsonb,text[],integer,boolean,jsonb) from public, anon, authenticated, service_role;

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
  points_to_win integer;
  bye_win_score integer;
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
    if v_rule like 'rr-v1:%' or v_rule like 'swiss-v3:%' then
      if (case when v_rule like 'rr-v1:%' then p_format = 'round_robin'
               else p_format = 'swiss' end) is not true
         or private.tiebreak_order_codes_v1(v_rule) is null then
        return false;
      end if;
    elsif p_format = 'round_robin' then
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

  if p_config ?| array['byeWinScore', 'byeLoseScore'] then
    if p_format is distinct from 'swiss'
       or (v_rule like 'swiss-v3:%') is not true
       or private.stage_plan_json_integer_v1(p_config->'pointsToWin', 1, 99) is not true then
      return false;
    end if;

    points_to_win := (p_config->>'pointsToWin')::numeric::integer;
    if p_config ? 'byeWinScore' and
       private.stage_plan_json_integer_v1(p_config->'byeWinScore', 1, points_to_win) is not true then
      return false;
    end if;

    bye_win_score := coalesce((p_config->>'byeWinScore')::numeric::integer, points_to_win);
    if p_config ? 'byeLoseScore' and
       private.stage_plan_json_integer_v1(p_config->'byeLoseScore', 0, bye_win_score - 1) is not true then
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

alter function private.stage_tiebreak_config_valid_v1(text,jsonb,boolean) owner to postgres;
revoke all on function private.stage_tiebreak_config_valid_v1(text,jsonb,boolean) from public, anon, authenticated, service_role;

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
  if p_rule like 'rr-v1:%' or p_rule like 'swiss-v3:%' then
    return private.score_rank_block_order_v1(
      p_stage_id, p_group, p_ids, p_results, coalesce(private.tiebreak_order_codes_v1(p_rule), array[]::text[]), p_step,
      p_allow_draws and p_rule like 'rr-v1:%',
      case when p_rule like 'swiss-v3:%' then private.score_swiss_fieldmin_values_v1(p_stage_id, p_results) end);
  end if;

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

alter function private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean) owner to postgres;
revoke all on function private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean) from public, anon, authenticated, service_role;

create or replace function private.score_swiss_bye_results_v1(
  p_format text, p_config jsonb, p_results jsonb
) returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  target integer;
  bye_against integer;
  points_to_win integer;
  rule text := coalesce(p_config->>'tiebreakRule', '');
  scored jsonb;
begin
  if p_format is distinct from 'swiss'
     or (rule not like 'swiss-v2:%' and rule not like 'swiss-v3:%')
     or not private.stage_tiebreak_config_valid_v1(p_format,p_config,null) then
    return p_results;
  end if;
  if rule like 'swiss-v3:%' then
    points_to_win := case when private.stage_plan_json_integer_v1(p_config->'pointsToWin', 1, 99)
      then (p_config->>'pointsToWin')::numeric::integer else 13 end;
    target := coalesce((p_config->>'byeWinScore')::numeric::integer, points_to_win);
    bye_against := coalesce((p_config->>'byeLoseScore')::numeric::integer,
      least(points_to_win / 2 + 1, target - 1));
  else
    target := coalesce((p_config->>'pointsToWin')::integer,13);
    bye_against := target / 2 + 1;
  end if;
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
revoke all on function private.score_swiss_bye_results_v1(text,jsonb,jsonb) from public, anon, authenticated, service_role;

create or replace function private.score_qualifiers_v1(p_stage_id uuid,p_ranking jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  cfg jsonb;
  rule text;
  codes text[];
  use_ratio boolean;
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
  rule := cfg->>'tiebreakRule';
  if rule like 'rr-v1:%' then
    codes := private.tiebreak_order_codes_v1(rule);
    use_ratio := 'rpr' = any(codes) or 'pr' = any(codes);
  else
    use_ratio := rule in ('h2h-ratio-v1','ratio-v1');
  end if;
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
            case when use_ratio then (r->>'pa')::numeric=0 end desc,
            case when use_ratio then (r->>'pf')::numeric/nullif((r->>'pa')::numeric,0) end desc nulls last,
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

alter function private.score_qualifiers_v1(uuid,jsonb) owner to postgres;
revoke all on function private.score_qualifiers_v1(uuid,jsonb) from public, anon, authenticated, service_role;

create or replace function private.stage_structure_change_config_valid_v1(
  p_format text,
  p_config jsonb,
  p_is_last_stage boolean,
  p_stage_entrant_count bigint
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  time_config jsonb;
  time_mode text;
  advance_count integer;
  group_count integer;
  next_stage_entrant_count bigint;
  full_advancement boolean := false;
begin
  if p_format is null
     or p_format not in ('round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim')
     or p_is_last_stage is null
     or p_config is null
     or pg_catalog.jsonb_typeof(p_config) <> 'object' then
    return false;
  end if;

  if not (p_config ?& array['format', 'pointsToWin', 'time', 'advanceCount'])
     or pg_catalog.jsonb_typeof(p_config -> 'format') <> 'string'
     or p_config ->> 'format' <> p_format
     or not private.stage_plan_json_integer_v1(p_config -> 'pointsToWin', 1, 99)
     or pg_catalog.jsonb_typeof(p_config -> 'time') <> 'object'
     or not (p_config -> 'time' ?& array['mode', 'bufferMinutes'])
     or not private.stage_plan_json_integer_v1(
       p_config -> 'time' -> 'bufferMinutes', 0, 120
     ) then
    return false;
  end if;

  if p_config ? 'forfeitWinScore' and not private.stage_plan_json_integer_v1(
    p_config -> 'forfeitWinScore', 1, (p_config -> 'pointsToWin')::integer
  ) then
    return false;
  end if;

  if p_config ? 'forfeitLoseScore' and not private.stage_plan_json_integer_v1(
    p_config -> 'forfeitLoseScore', 0,
    coalesce((p_config -> 'forfeitWinScore')::integer, (p_config -> 'pointsToWin')::integer) - 1
  ) then
    return false;
  end if;

  if p_config ? 'cycleCount' and (
    p_format <> 'round_robin'
    or not private.stage_plan_json_integer_v1(
      p_config -> 'cycleCount', 1, private.stage_cycle_count_max_v1()
    )
  ) then
    return false;
  end if;

  if p_format = 'group_double_elim' then
    if exists (
         select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
           'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule'
         )
       )
       or p_config ? 'grandFinal'
       or (p_config ? 'pairingRule' and (
         pg_catalog.jsonb_typeof(p_config -> 'pairingRule') <> 'string'
         or p_config ->> 'pairingRule' <> 'avoid-v1'
         or p_config ? 'byeRule'
       )) then
      return false;
    end if;
  else
  if exists (
       select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
       where item.key not in (
         'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'byeWinScore', 'byeLoseScore', 'time', 'advanceCount', 'groupCount',
         'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
           'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'allowDraws', 'cycleCount'
       )
     )
     or (p_config ? 'pairingRule' and (
       pg_catalog.jsonb_typeof(p_config -> 'pairingRule') <> 'string'
       or p_config ->> 'pairingRule' not in ('avoid-v1', 'crossover-v1', 'draw-v1')
       or (p_config ->> 'pairingRule' in ('crossover-v1', 'draw-v1')
         and p_format not in ('single_elim', 'double_elim'))
     ))
     or (p_config ? 'byeRule' and (
       pg_catalog.jsonb_typeof(p_config -> 'byeRule') <> 'string'
       or p_config ->> 'byeRule' not in ('draw', 'fill-best-next')
       or p_config ->> 'pairingRule' is distinct from 'draw-v1'
     ))
     or (p_config ? 'placementRule' and (
       p_format <> 'double_elim'
       or pg_catalog.jsonb_typeof(p_config -> 'placementRule') <> 'string'
       or p_config ->> 'placementRule' <> 'band'
     ))
     or (p_config ? 'tieMode' and (
       p_format not in ('single_elim', 'double_elim')
       or pg_catalog.jsonb_typeof(p_config -> 'tieMode') <> 'string'
       or p_config ->> 'tieMode' not in ('playoff', 'tie')
     ))
     or (p_config ? 'groupMethod' and (
       p_format <> 'round_robin'
       or pg_catalog.jsonb_typeof(p_config -> 'groupMethod') <> 'string'
       or p_config ->> 'groupMethod' not in ('random', 'seed')
     ))
     or (p_config ? 'sameUnit' and (
       p_format <> 'round_robin'
       or pg_catalog.jsonb_typeof(p_config -> 'sameUnit') <> 'string'
       or p_config ->> 'sameUnit' not in ('separate', 'allow')
     ))
     or (p_config ? 'groupAdvanceCounts' and p_format <> 'round_robin')
     or (p_format = 'double_elim'
       and p_config ->> 'tieMode' = 'tie'
       and p_config ->> 'placementRule' is distinct from 'band') then
    return false;
  end if;
  end if;

  if p_config ? 'allowDraws' and (
    p_format <> 'round_robin'
    or pg_catalog.jsonb_typeof(p_config -> 'allowDraws') <> 'boolean'
    or (p_config -> 'allowDraws' = 'true'::jsonb
      and coalesce(p_config #>> '{time,mode}', '') not in ('timed', 'ends'))
  ) then
    return false;
  end if;

  -- M7 (#19): the three optional ranking keys. The key counts below leave
  -- them out, so a stage without them validates exactly as before.
  if not private.stage_tiebreak_config_valid_v1(p_format, p_config, p_is_last_stage) then
    return false;
  end if;

  if (p_format = 'round_robin' and (
        not (p_config ? 'groupCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[])) <> 5
            + (case when p_config ? 'pairingRule' then 1 else 0 end)
            + (case when p_config ? 'groupMethod' then 1 else 0 end)
            + (case when p_config ? 'sameUnit' then 1 else 0 end)
            + (case when p_config ? 'allowDraws' then 1 else 0 end)
            + (case when p_config ? 'cycleCount' then 1 else 0 end)
            + (case when p_config ? 'groupAdvanceCounts' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 1, 32)
      ))
     or (p_format = 'swiss' and (
        not (p_config ? 'roundCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore', 'byeWinScore', 'byeLoseScore']::text[]))
             <> 5 + (case when p_config ? 'pairingRule' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'roundCount', 1, 32)
      ))
     or (p_format = 'single_elim' and (
        not (p_config ? 'placementScope')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
         <> 5
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
               + (case when p_config ? 'byeRule' then 1 else 0 end)
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
         <> 6
               + (case when p_config ? 'placementRule' then 1 else 0 end)
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
               + (case when p_config ? 'byeRule' then 1 else 0 end)
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or pg_catalog.jsonb_typeof(p_config -> 'grandFinal') <> 'string'
        or p_config ->> 'grandFinal' not in ('none', 'single', 'reset')
        or not private.stage_plan_json_integer_v1(
          p_config -> 'placementScope',
          case when p_config ->> 'placementRule' = 'band' then 1 else 2 end,
          8
        )
        or (p_config ->> 'placementRule' is distinct from 'band'
          and p_config ->> 'placementScope' not in ('2', '4', '8'))
      ))
     or (p_format = 'group_double_elim' and (
        not (p_config ?& array[
          'groupCount', 'groupMethod', 'sameUnit', 'placementScope',
          'placementRule', 'tieMode'
        ])
        or p_config ? 'grandFinal'
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
             <> 10 + (case when p_config ? 'pairingRule' then 1 else 0 end)
                + (case when p_config ? 'groupAdvanceCounts' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 2, 32)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
        or pg_catalog.jsonb_typeof(p_config -> 'placementRule') <> 'string'
        or p_config ->> 'placementRule' <> 'band'
        or pg_catalog.jsonb_typeof(p_config -> 'tieMode') <> 'string'
        or p_config ->> 'tieMode' not in ('playoff', 'tie')
        or pg_catalog.jsonb_typeof(p_config -> 'groupMethod') <> 'string'
        or p_config ->> 'groupMethod' not in ('random', 'seed')
        or pg_catalog.jsonb_typeof(p_config -> 'sameUnit') <> 'string'
        or p_config ->> 'sameUnit' not in ('separate', 'allow')
      )) then
    return false;
  end if;

  if p_config -> 'advanceCount' <> 'null'::jsonb
     and not private.stage_plan_json_integer_v1(
       p_config -> 'advanceCount',
       2,
       200
     ) then
    return false;
  end if;

  -- Every entrant advances. Needs no cut: elimination skips the placementScope
  -- cap (double elimination needs band placements to rank every loser) and
  -- group double elimination skips the equal-per-group split.
  if p_stage_entrant_count is not null
     and p_config -> 'advanceCount' <> 'null'::jsonb
     and (p_config ->> 'advanceCount')::integer = p_stage_entrant_count then
    full_advancement := true;
  end if;

  if full_advancement
     and p_format = 'double_elim'
     and p_config ->> 'placementRule' is distinct from 'band' then
    return false;
  end if;

  if p_format = 'group_double_elim' then
    group_count := (p_config ->> 'groupCount')::integer;
    -- M3: groupAdvanceCounts replaces the equal split (checked below).
    if p_config -> 'advanceCount' <> 'null'::jsonb and not full_advancement
       and not (p_config ? 'groupAdvanceCounts') then
      advance_count := (p_config ->> 'advanceCount')::integer;
      if advance_count % group_count <> 0
         or advance_count / group_count > (p_config ->> 'placementScope')::integer then
        return false;
      end if;
    end if;
  end if;

  if (p_is_last_stage and p_config -> 'advanceCount' <> 'null'::jsonb)
     or (p_format = 'group_double_elim' and p_is_last_stage)
     or (not p_is_last_stage and p_config -> 'advanceCount' = 'null'::jsonb)
     or (
       p_format = 'single_elim'
       and (p_config ->> 'placementScope')::numeric::integer = 1
       and not p_is_last_stage
     )
     or (
       p_format in ('single_elim', 'double_elim')
       and not full_advancement
       and p_config -> 'advanceCount' <> 'null'::jsonb
       and (p_config ->> 'advanceCount')::numeric::integer
           > (p_config ->> 'placementScope')::numeric::integer
     ) then
    return false;
  end if;

  -- M3: per-group advance counts (shape, sum, last stage, group size caps,
  -- placementScope unless a whole group advances).
  if not private.group_advance_counts_valid_v1(
       p_format, p_config, p_is_last_stage, p_stage_entrant_count
     ) then
    return false;
  end if;

  if not p_is_last_stage then
    advance_count := (p_config ->> 'advanceCount')::numeric::integer;
    next_stage_entrant_count := advance_count;

    if next_stage_entrant_count < 2 then
      return false;
    end if;
  end if;

  time_config := p_config -> 'time';
  if pg_catalog.jsonb_typeof(time_config -> 'mode') <> 'string'
     or time_config ->> 'mode' not in ('timed', 'ends', 'open') then
    return false;
  end if;

  time_mode := time_config ->> 'mode';
  if time_config ? 'extraEnds' and (
    time_mode <> 'timed'
    or not private.stage_plan_json_integer_v1(time_config -> 'extraEnds', 0, 2)
  ) then
    return false;
  end if;
  if (time_mode in ('timed', 'open') and (
        not (time_config ? 'minutes')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 3
        + (case when time_mode = 'timed' and time_config ? 'extraEnds' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(time_config -> 'minutes', 1, 600)
      ))
     or (time_mode = 'ends' and (
        not (time_config ?& array['endsLimit', 'minutesPerEnd'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 4
        or not private.stage_plan_json_integer_v1(time_config -> 'endsLimit', 1, 21)
        or not private.stage_plan_json_integer_v1(time_config -> 'minutesPerEnd', 1, 60)
      )) then
    return false;
  end if;

  return true;
exception
  when others then
    return false;
end;
$$;

alter function private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint) owner to postgres;
revoke all on function private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint) from public, anon, authenticated, service_role;

create or replace function public.replace_division_stage_plan_v1(
  p_tournament_id uuid,
  p_division_id uuid,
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
  current_revision bigint;
  next_revision bigint;
  stage_count integer;
  item jsonb;
  config jsonb;
  time_config jsonb;
  format_value text;
  time_mode text;
  existing_stage_id uuid;
  existing_stage_ids uuid[] := array[]::uuid[];
  item_index integer := 0;
  max_stage_order integer;
  parking_offset integer;
  stage_entrant_count bigint;
  stage_input_entrant_count bigint;
  previous_stage_entrant_count bigint;
  next_stage_entrant_count bigint;
  placement_scope integer;
  advance_count integer;
  group_count integer;
  previous_format text;
  previous_config jsonb;
  cleared_draw_stage_ids uuid[];
begin
  -- Reject before blocking on another tenant's advisory lock.
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_owner'
    );
  end if;

  if exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.published_at is not null
  ) then
    raise exception using errcode = '55000', message = 'tournament_published';
  end if;

  if not exists (
    select 1
    from public.divisions as division
    where division.id = p_division_id
      and division.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'wrong_division'
    );
  end if;

  select tournament.schedule_revision
  into current_revision
  from public.tournaments as tournament
  where tournament.id = p_tournament_id
    and tournament.owner_id = (select auth.uid());

  if p_expected_revision is null
     or current_revision is null
     or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'stale_revision'
    );
  end if;

  -- Match the server wire parser's 64 KiB / 16-stage bounds.  Check bytes
  -- before walking JSON so hostile payload cost is bounded.
  if p_payload is null
     or pg_catalog.octet_length(p_payload::text) > 65536
     or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  if not (p_payload ?& array['version', 'stages'])
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_payload)) <> 2
     or not private.stage_plan_json_integer_v1(p_payload -> 'version', 1, 1)
     or pg_catalog.jsonb_typeof(p_payload -> 'stages') <> 'array' then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  stage_count := pg_catalog.jsonb_array_length(p_payload -> 'stages');
  if stage_count < 1 or stage_count > 16 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;

  select pg_catalog.count(*)
  into stage_entrant_count
  from public.teams as team
  where team.tournament_id = p_tournament_id
    and team.division_id = p_division_id;

  -- Validate the closed payload contract before any write.  Config values are
  -- already domain-validated by the server, but SQL still requires canonical
  -- storage shape, exact fields, matching formats, and bounded scalar values.
  for item in
    select value
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    item_index := item_index + 1;
    stage_input_entrant_count := stage_entrant_count;

    if pg_catalog.jsonb_typeof(item) <> 'object' then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if not (item ?& array['existing_stage_id', 'name', 'format', 'config'])
       or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(item)) <> 4
       or pg_catalog.jsonb_typeof(item -> 'name') <> 'string'
       or pg_catalog.length(pg_catalog.btrim(item ->> 'name')) < 1
       or pg_catalog.length(item ->> 'name') > 80
       or pg_catalog.jsonb_typeof(item -> 'format') <> 'string'
       or item ->> 'format' not in (
         'round_robin', 'swiss', 'single_elim', 'double_elim', 'group_double_elim'
       )
       or pg_catalog.jsonb_typeof(item -> 'config') <> 'object' then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    format_value := item ->> 'format';
    config := item -> 'config';

    if not private.stage_pairing_config_valid_v1(
      previous_format, previous_config, format_value, config,
      previous_stage_entrant_count
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if not (config ?& array['format', 'pointsToWin', 'time', 'advanceCount'])
       or pg_catalog.jsonb_typeof(config -> 'format') <> 'string'
       or config ->> 'format' <> format_value
       or not private.stage_plan_json_integer_v1(config -> 'pointsToWin', 1, 99)
       or pg_catalog.jsonb_typeof(config -> 'time') <> 'object'
       or not (config -> 'time' ?& array['mode', 'bufferMinutes'])
       or not private.stage_plan_json_integer_v1(
         config -> 'time' -> 'bufferMinutes', 0, 120
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if config ? 'forfeitWinScore' and not private.stage_plan_json_integer_v1(
      config -> 'forfeitWinScore', 1, (config -> 'pointsToWin')::integer
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;

    if config ? 'forfeitLoseScore' and not private.stage_plan_json_integer_v1(
      config -> 'forfeitLoseScore', 0,
      coalesce((config -> 'forfeitWinScore')::integer, (config -> 'pointsToWin')::integer) - 1
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;

    if config ? 'cycleCount' and (
      format_value <> 'round_robin'
      or not private.stage_plan_json_integer_v1(
        config -> 'cycleCount', 1, private.stage_cycle_count_max_v1()
      )
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;

    if format_value = 'group_double_elim' then
      if exists (
           select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
           where item.key not in (
             'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'time', 'advanceCount', 'groupCount',
             'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
             'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule'
           )
         )
         or (config ? 'pairingRule' and (
           pg_catalog.jsonb_typeof(config -> 'pairingRule') <> 'string'
           or config ->> 'pairingRule' <> 'avoid-v1'
         ))
         or config ? 'byeRule' then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    else
    if exists (
         select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'forfeitWinScore', 'forfeitLoseScore', 'byeWinScore', 'byeLoseScore', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
             'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'allowDraws', 'cycleCount'
         )
       )
       or (config ? 'pairingRule' and (
         pg_catalog.jsonb_typeof(config -> 'pairingRule') <> 'string'
         or config ->> 'pairingRule' not in ('avoid-v1', 'crossover-v1', 'draw-v1')
         or (config ->> 'pairingRule' in ('crossover-v1', 'draw-v1')
           and format_value not in ('single_elim', 'double_elim'))
       ))
       or (config ? 'byeRule' and (
         pg_catalog.jsonb_typeof(config -> 'byeRule') <> 'string'
         or config ->> 'byeRule' not in ('draw', 'fill-best-next')
         or config ->> 'pairingRule' is distinct from 'draw-v1'
       ))
       or (config ? 'placementRule' and (
         format_value <> 'double_elim'
         or pg_catalog.jsonb_typeof(config -> 'placementRule') <> 'string'
         or config ->> 'placementRule' <> 'band'
       ))
       or (config ? 'tieMode' and (
         format_value not in ('single_elim', 'double_elim')
         or pg_catalog.jsonb_typeof(config -> 'tieMode') <> 'string'
         or config ->> 'tieMode' not in ('playoff', 'tie')
       ))
       or (config ? 'groupMethod' and (
         format_value <> 'round_robin'
         or pg_catalog.jsonb_typeof(config -> 'groupMethod') <> 'string'
         or config ->> 'groupMethod' not in ('random', 'seed')
       ))
       or (config ? 'sameUnit' and (
         format_value <> 'round_robin'
         or pg_catalog.jsonb_typeof(config -> 'sameUnit') <> 'string'
         or config ->> 'sameUnit' not in ('separate', 'allow')
       ))
       or (config ? 'groupAdvanceCounts' and format_value <> 'round_robin')
       or (format_value = 'double_elim'
         and config ->> 'tieMode' = 'tie'
         and config ->> 'placementRule' is distinct from 'band') then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;
    end if;

    if config ? 'allowDraws' and (
      format_value <> 'round_robin'
      or pg_catalog.jsonb_typeof(config -> 'allowDraws') <> 'boolean'
      or (config -> 'allowDraws' = 'true'::jsonb
        and coalesce(config #>> '{time,mode}', '') not in ('timed', 'ends'))
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;

    -- M7 (#19): the three optional ranking keys; the key counts below leave
    -- them out.
    if not private.stage_tiebreak_config_valid_v1(
      format_value, config, item_index = stage_count
    ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    -- Canonical config keys are format-specific and closed.
    if (format_value = 'round_robin' and (
          not (config ? 'groupCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[])) <> 5
            + (case when config ? 'pairingRule' then 1 else 0 end)
            + (case when config ? 'groupMethod' then 1 else 0 end)
            + (case when config ? 'sameUnit' then 1 else 0 end)
            + (case when config ? 'allowDraws' then 1 else 0 end)
            + (case when config ? 'cycleCount' then 1 else 0 end)
            + (case when config ? 'groupAdvanceCounts' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 1, 32)
       ))
       or (format_value = 'swiss' and (
          not (config ? 'roundCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore', 'byeWinScore', 'byeLoseScore']::text[]))
               <> 5 + (case when config ? 'pairingRule' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'roundCount', 1, 32)
       ))
       or (format_value = 'single_elim' and (
          not (config ? 'placementScope')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
             <> 5
                 + (case when config ? 'pairingRule' then 1 else 0 end)
                 + (case when config ? 'byeRule' then 1 else 0 end)
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
             <> 6
                 + (case when config ? 'placementRule' then 1 else 0 end)
                 + (case when config ? 'pairingRule' then 1 else 0 end)
                 + (case when config ? 'byeRule' then 1 else 0 end)
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or pg_catalog.jsonb_typeof(config -> 'grandFinal') <> 'string'
          or config ->> 'grandFinal' not in ('none', 'single', 'reset')
          or not private.stage_plan_json_integer_v1(
            config -> 'placementScope',
            case when config ->> 'placementRule' = 'band' then 1 else 2 end,
            8
          )
          or (config ->> 'placementRule' is distinct from 'band'
            and config ->> 'placementScope' not in ('2', '4', '8'))
       ))
       or (format_value = 'group_double_elim' and (
          not (config ?& array[
            'groupCount', 'groupMethod', 'sameUnit', 'placementScope',
            'placementRule', 'tieMode'
          ])
          or config ? 'grandFinal'
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'forfeitWinScore', 'forfeitLoseScore']::text[]))
               <> 10 + (case when config ? 'pairingRule' then 1 else 0 end)
                  + (case when config ? 'groupAdvanceCounts' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 2, 32)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
          or pg_catalog.jsonb_typeof(config -> 'placementRule') <> 'string'
          or config ->> 'placementRule' <> 'band'
          or pg_catalog.jsonb_typeof(config -> 'tieMode') <> 'string'
          or config ->> 'tieMode' not in ('playoff', 'tie')
          or pg_catalog.jsonb_typeof(config -> 'groupMethod') <> 'string'
          or config ->> 'groupMethod' not in ('random', 'seed')
          or pg_catalog.jsonb_typeof(config -> 'sameUnit') <> 'string'
          or config ->> 'sameUnit' not in ('separate', 'allow')
       )) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if config -> 'advanceCount' <> 'null'::jsonb
       and not private.stage_plan_json_integer_v1(
         config -> 'advanceCount',
         2,
         200
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if (format_value = 'group_double_elim' and item_index = stage_count)
       or (item_index = stage_count and config -> 'advanceCount' <> 'null'::jsonb)
       or (item_index < stage_count and config -> 'advanceCount' = 'null'::jsonb)
       or (
         format_value = 'single_elim'
         and (config ->> 'placementScope')::numeric::integer = 1
         and item_index < stage_count
       )
       or (
         format_value in ('single_elim', 'double_elim')
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::numeric::integer
             > (config ->> 'placementScope')::numeric::integer
         and (config ->> 'advanceCount')::numeric::integer
             <> stage_entrant_count
       )
       or (
         -- Full advancement of a double elimination needs band placements.
         format_value = 'double_elim'
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::numeric::integer = stage_entrant_count
         and config ->> 'placementRule' is distinct from 'band'
       )
       or (
         -- M3: groupAdvanceCounts replaces the equal split (checked below).
         format_value = 'group_double_elim'
         and config -> 'advanceCount' <> 'null'::jsonb
         and (config ->> 'advanceCount')::numeric::integer
             <> stage_entrant_count
         and not (config ? 'groupAdvanceCounts')
         and (
           (config ->> 'advanceCount')::numeric::integer
             % (config ->> 'groupCount')::numeric::integer <> 0
           or (config ->> 'advanceCount')::numeric::integer
             / (config ->> 'groupCount')::numeric::integer
             > (config ->> 'placementScope')::numeric::integer
         )
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if format_value in ('single_elim', 'double_elim') then
      placement_scope := (config ->> 'placementScope')::numeric::integer;
      if placement_scope > stage_entrant_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    end if;

    if format_value = 'group_double_elim' then
      group_count := (config ->> 'groupCount')::numeric::integer;
      placement_scope := (config ->> 'placementScope')::numeric::integer;
      if group_count::bigint * 2 > stage_entrant_count
         or placement_scope > stage_entrant_count / group_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    end if;

    if format_value = 'round_robin' then
      group_count := (config ->> 'groupCount')::numeric::integer;
      if group_count::bigint * 2 > stage_entrant_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
    end if;

    -- M3: per-group advance counts against this stage's entrant count.
    if not private.group_advance_counts_valid_v1(
         format_value, config, item_index = stage_count, stage_entrant_count
       ) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if item_index < stage_count then
      advance_count := (config ->> 'advanceCount')::numeric::integer;
      if format_value in ('single_elim', 'double_elim')
         and advance_count <> stage_entrant_count
         and not private.stage_placement_tie_boundary_valid_v1(
           format_value, config, stage_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      if format_value = 'group_double_elim'
         and not private.stage_group_double_elim_tie_boundary_valid_v2(
           config, stage_entrant_count
         ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      next_stage_entrant_count := advance_count;

      if next_stage_entrant_count < 2
         or next_stage_entrant_count > stage_entrant_count then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      stage_entrant_count := next_stage_entrant_count;
    end if;

    time_config := config -> 'time';
    if pg_catalog.jsonb_typeof(time_config -> 'mode') <> 'string'
       or time_config ->> 'mode' not in ('timed', 'ends', 'open') then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    time_mode := time_config ->> 'mode';
    if time_config ? 'extraEnds' and (
      time_mode <> 'timed'
      or not private.stage_plan_json_integer_v1(time_config -> 'extraEnds', 0, 2)
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
    end if;
    if (time_mode in ('timed', 'open') and (
          not (time_config ? 'minutes')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 3
          + (case when time_mode = 'timed' and time_config ? 'extraEnds' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(time_config -> 'minutes', 1, 600)
       ))
       or (time_mode = 'ends' and (
          not (time_config ?& array['endsLimit', 'minutesPerEnd'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(time_config)) <> 4
          or not private.stage_plan_json_integer_v1(time_config -> 'endsLimit', 1, 21)
          or not private.stage_plan_json_integer_v1(
            time_config -> 'minutesPerEnd', 1, 60
          )
       )) then
      return pg_catalog.jsonb_build_object(
        'version', 1, 'ok', false, 'code', 'invalid_payload'
      );
    end if;

    if item -> 'existing_stage_id' <> 'null'::jsonb then
      if pg_catalog.jsonb_typeof(item -> 'existing_stage_id') <> 'string'
         or item ->> 'existing_stage_id' !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;

      existing_stage_id := (item ->> 'existing_stage_id')::uuid;
      if existing_stage_id = any(existing_stage_ids) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'invalid_payload'
        );
      end if;
      existing_stage_ids := pg_catalog.array_append(
        existing_stage_ids, existing_stage_id
      );

      if not exists (
        select 1
        from public.stages as stage
        where stage.id = existing_stage_id
          and stage.division_id = p_division_id
          and stage.tournament_id = p_tournament_id
      ) then
        return pg_catalog.jsonb_build_object(
          'version', 1, 'ok', false, 'code', 'wrong_division'
        );
      end if;
    end if;

    previous_format := format_value;
    previous_config := config;
    previous_stage_entrant_count := stage_input_entrant_count;
  end loop;

  -- This check is intentionally division-wide and precedes every delete.  It
  -- prevents an omitted stage from silently cascading away scheduled rows.
  if exists (
    select 1
    from public.matches as match
    where match.division_id = p_division_id
      and match.tournament_id = p_tournament_id
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'existing_matches'
    );
  end if;

  select coalesce(pg_catalog.max(stage.stage_order), 0)
  into max_stage_order
  from public.stages as stage
  where stage.division_id = p_division_id;

  if max_stage_order > 1073741815 then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'invalid_payload'
    );
  end if;
  parking_offset := max_stage_order + 17;

  -- M2: a draw without matches no longer locks the whole plan. Every current
  -- draw of this division is cleared unless its stage stays the first stage,
  -- keeps its id and keeps the same draw input signature. That covers a
  -- changed, deleted or moved stage together with every later stage, and every
  -- draw that would not stay on stage 1 (for example draws left behind by
  -- cancel_tournament or apply_advancement_v1). It runs after every rejection
  -- above, so a rejected call never clears anything, and before the delete and
  -- update below, which the delete guard and the graph guard would otherwise
  -- block. One statement invalidates and audits, as change_stage_structure.
  with planned as (
    select
      (planned_item.value ->> 'existing_stage_id')::uuid as stage_id,
      planned_item.ordinality::integer as next_stage_order,
      planned_item.value ->> 'format' as next_format,
      planned_item.value -> 'config' as next_config
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
      with ordinality as planned_item(value, ordinality)
    where planned_item.value -> 'existing_stage_id' <> 'null'::jsonb
  ), invalidated as (
    update public.stage_draws as draw
    set is_current = false
    from public.stages as stage
    left join planned on planned.stage_id = stage.id
    where draw.stage_id = stage.id
      and draw.tournament_id = p_tournament_id
      and draw.is_current
      and stage.division_id = p_division_id
      and stage.tournament_id = p_tournament_id
      and not (
        planned.stage_id is not null
        and stage.stage_order = 1
        and planned.next_stage_order = 1
        and private.stage_draw_input_signature_v1(stage.format::text, stage.config)
          is not distinct from private.stage_draw_input_signature_v1(
            planned.next_format, planned.next_config
          )
      )
    returning draw.stage_id, draw.tournament_id, draw.version, draw.snapshot,
      stage.name as stage_name, stage.stage_order
  ), audited as (
    insert into public.stage_draw_audits (
      stage_id, tournament_id, stage_name, actor, reason, prev_version, next_version,
      prev_groups, next_groups
    )
    select
      invalidated.stage_id,
      invalidated.tournament_id,
      invalidated.stage_name,
      (select auth.uid()),
      '賽制變更',
      invalidated.version,
      null,
      private.stage_draw_output_v1(invalidated.snapshot),
      null
    from invalidated
  )
  select pg_catalog.array_agg(invalidated.stage_id order by invalidated.stage_order)
  into cleared_draw_stage_ids
  from invalidated;

  delete from public.stages as stage
  where stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id
    and not (stage.id = any(existing_stage_ids));

  update public.stages as stage
  set stage_order = stage.stage_order + parking_offset
  where stage.division_id = p_division_id
    and stage.tournament_id = p_tournament_id;

  item_index := 0;
  for item in
    select value
    from pg_catalog.jsonb_array_elements(p_payload -> 'stages')
  loop
    item_index := item_index + 1;
    format_value := item ->> 'format';

    if item -> 'existing_stage_id' = 'null'::jsonb then
      insert into public.stages (
        tournament_id, division_id, stage_order, name, format, config
      ) values (
        p_tournament_id,
        p_division_id,
        item_index,
        item ->> 'name',
        format_value::public.stage_format,
        item -> 'config'
      );
    else
      existing_stage_id := (item ->> 'existing_stage_id')::uuid;
      update public.stages as stage
      set stage_order = item_index,
          name = item ->> 'name',
          format = format_value::public.stage_format,
          config = item -> 'config'
      where stage.id = existing_stage_id
        and stage.division_id = p_division_id
        and stage.tournament_id = p_tournament_id;
    end if;
  end loop;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  -- clearedDrawStageIds is present only when a draw was cleared, so a call
  -- that clears nothing keeps the pre-M2 response shape for older readers.
  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'code', 'applied',
    'revision', next_revision,
    'stage_count', stage_count
  ) || case
    when cleared_draw_stage_ids is null then '{}'::jsonb
    else pg_catalog.jsonb_build_object(
      'clearedDrawStageIds', pg_catalog.to_jsonb(cleared_draw_stage_ids)
    )
  end;
end;
$$;

alter function public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb) owner to postgres;
revoke all on function public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb) to authenticated;

create or replace function public.get_public_rules_v1(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_tournament_id uuid;
  tournament_slug text;
  tournament_name text;
  tournament_venue text;
  tournament_units jsonb;
  tournament_public boolean;
  rules_row public.tournament_rules%rowtype;
  visible jsonb;
  visible_keys text[];
  show_venue boolean;
  show_days boolean;
  show_eligibility boolean;
  show_competition boolean;
  unit_keys text[] := '{}';
  units_out jsonb;
  registration_out jsonb := null;
  award_out jsonb := null;
  event_days_out jsonb := null;
  divisions_out jsonb := null;
  sections_out jsonb;
begin
  if p_slug is null or pg_catalog.length(p_slug) > 64 or p_slug !~ '^[a-z0-9-]{6,64}$' then
    return null;
  end if;

  select tournament.id, tournament.public_slug, tournament.name, tournament.venue,
         tournament.units, tournament.is_public
  into target_tournament_id, tournament_slug, tournament_name, tournament_venue,
       tournament_units, tournament_public
  from public.tournaments as tournament
  join public.tournament_rules as rules on rules.tournament_id = tournament.id
  where tournament.public_slug = p_slug
    and rules.published_at is not null;

  if not found then
    return null;
  end if;

  select * into rules_row
  from public.tournament_rules as rules
  where rules.tournament_id = target_tournament_id;

  visible := private.rules_visible_sections_v1(rules_row.sections);

  select coalesce(pg_catalog.array_agg(section.value ->> 'key'), '{}')
  into visible_keys
  from pg_catalog.jsonb_array_elements(visible) as section(value);

  show_venue := 'venue' = any (visible_keys);
  show_days := 'dates' = any (visible_keys) or 'times' = any (visible_keys);
  show_eligibility := 'eligibility' = any (visible_keys);
  show_competition := 'competition' = any (visible_keys);

  if 'organizers' = any (visible_keys) then
    unit_keys := unit_keys || array['supervisor', 'host', 'executor'];
  end if;
  if 'coHosts' = any (visible_keys) then
    unit_keys := unit_keys || array['coHost', 'sponsor'];
  end if;

  -- units are validated (tournament_units_valid_v1): arrays of strings only.
  select coalesce(pg_catalog.jsonb_object_agg(unit.key, unit.value), '{}'::jsonb)
  into units_out
  from pg_catalog.jsonb_each(tournament_units) as unit(key, value)
  where unit.key = any (unit_keys);

  if 'registration' = any (visible_keys) then
    registration_out := pg_catalog.jsonb_build_object(
      'deadline', pg_catalog.to_char(rules_row.registration_deadline, 'YYYY-MM-DD'),
      'url', rules_row.registration_url,
      'contacts', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'name', contact.value ->> 'name',
          'phone', case when pg_catalog.jsonb_typeof(contact.value -> 'phone') = 'string'
            then contact.value ->> 'phone' end,
          'email', case when pg_catalog.jsonb_typeof(contact.value -> 'email') = 'string'
            then contact.value ->> 'email' end
        ) order by contact.ordinality), '[]'::jsonb)
        from pg_catalog.jsonb_array_elements(rules_row.contacts) with ordinality as contact(value, ordinality)
      ),
      'entryFee', rules_row.entry_fee
    );
  end if;

  if 'awards' = any (visible_keys) and rules_row.award_rule is not null then
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'minTeams', (tier.value -> 'minTeams')::numeric::integer,
      'places', (tier.value -> 'places')::numeric::integer
    ) order by tier.ordinality)
    into award_out
    from pg_catalog.jsonb_array_elements(rules_row.award_rule) with ordinality as tier(value, ordinality);
  end if;

  if show_days then
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'date', pg_catalog.to_char(day.day_date, 'YYYY-MM-DD'),
      'startMinute', day.start_minute,
      'endMinute', day.end_minute
    ) order by day.day_date), '[]'::jsonb)
    into event_days_out
    from public.event_days as day
    where day.tournament_id = target_tournament_id;
  end if;

  if show_days or show_eligibility or show_competition then
    select coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('order', division.division_order, 'name', division.name)
      || case when show_eligibility then pg_catalog.jsonb_build_object(
           'teamCap', division.team_cap,
           'playFormat', division.play_format,
           'playFormatCustom', division.play_format_custom,
           'targetDistanceMin', division.target_distance_min,
           'targetDistanceMax', division.target_distance_max
         ) else '{}'::jsonb end
      || case when show_days then pg_catalog.jsonb_build_object('days', (
           select coalesce(pg_catalog.jsonb_agg(division_day.value order by division_day.day_date), '[]'::jsonb)
           from (
             select day.day_date,
                    pg_catalog.jsonb_build_object(
                      'date', pg_catalog.to_char(day.day_date, 'YYYY-MM-DD'),
                      'windows', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        -- null = the venue's time that day (divisionDayWindows in TS)
                        'start', coalesce(window_row.start_minute, day.start_minute),
                        'end', coalesce(window_row.end_minute, day.end_minute)
                      ) order by window_row.window_no)
                    ) as value
             from public.division_days as window_row
             join public.event_days as day
               on day.id = window_row.event_day_id
              and day.tournament_id = window_row.tournament_id
             where window_row.tournament_id = target_tournament_id
               and window_row.division_id = division.id
             group by day.id, day.day_date
           ) as division_day
         )) else '{}'::jsonb end
      || case when show_competition then pg_catalog.jsonb_build_object('stages', (
           select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'stageOrder', stage.stage_order,
             'name', stage.name,
             -- Whitelisted keys with scalar values only; time whitelisted per key.
             'config', (
               select coalesce(pg_catalog.jsonb_object_agg(entry.key,
                 case when entry.key = 'time' then (
                   select coalesce(pg_catalog.jsonb_object_agg(time_entry.key, time_entry.value), '{}'::jsonb)
                   from pg_catalog.jsonb_each(entry.value) as time_entry(key, value)
                   where time_entry.key in ('mode', 'minutes', 'endsLimit', 'minutesPerEnd', 'bufferMinutes')
                     and pg_catalog.jsonb_typeof(time_entry.value) in ('string', 'number')
                 ) else entry.value end
               ), '{}'::jsonb)
               from pg_catalog.jsonb_each(
                 case when pg_catalog.jsonb_typeof(stage.config) = 'object' then stage.config else '{}'::jsonb end
               ) as entry(key, value)
               where (entry.key = 'time' and pg_catalog.jsonb_typeof(entry.value) = 'object')
                  or (entry.key in ('format', 'pointsToWin', 'groupCount', 'roundCount', 'advanceCount', 'grandFinal')
                      and pg_catalog.jsonb_typeof(entry.value) in ('string', 'number', 'null'))
                  or (entry.key = 'forfeitWinScore' and pg_catalog.jsonb_typeof(entry.value) = 'number')
                  or (entry.key = 'cycleCount' and stage.format = 'round_robin'
                      and entry.value in ('1'::jsonb, '2'::jsonb, '3'::jsonb, '4'::jsonb))
                  or (entry.key = 'forfeitLoseScore' and pg_catalog.jsonb_typeof(entry.value) = 'number')
                  or (entry.key in ('byeWinScore', 'byeLoseScore')
                      and pg_catalog.jsonb_typeof(entry.value) = 'number'
                      and stage.format = 'swiss'
                      and stage.config->>'tiebreakRule' like 'swiss-v3:%')
             )
           ) order by stage.stage_order), '[]'::jsonb)
           from public.stages as stage
           where stage.tournament_id = target_tournament_id
             and stage.division_id = division.id
         )) else '{}'::jsonb end
      order by division.division_order), '[]'::jsonb)
    into divisions_out
    from public.divisions as division
    where division.tournament_id = target_tournament_id;
  end if;

  -- title null = the built-in default title (the app fills it in).
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'key', section.value ->> 'key',
    'title', section.value -> 'title',
    'body', section.value ->> 'body'
  ) order by section.ordinality), '[]'::jsonb)
  into sections_out
  from pg_catalog.jsonb_array_elements(visible) with ordinality as section(value, ordinality);

  return pg_catalog.jsonb_build_object(
    'tournament', pg_catalog.jsonb_build_object(
      'code', tournament_slug,
      'name', tournament_name,
      'venue', case when show_venue then tournament_venue end,
      'units', units_out
    ),
    'registration', registration_out,
    'awardRule', award_out,
    'eventDays', event_days_out,
    'divisions', divisions_out,
    'rules', pg_catalog.jsonb_build_object(
      'sections', sections_out,
      'updatedAt', rules_row.content_updated_at
    ),
    'published', tournament_public
  );
end;
$$;

alter function public.get_public_rules_v1(text) owner to postgres;
revoke all on function public.get_public_rules_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.get_public_rules_v1(text) to anon, authenticated;

notify pgrst, 'reload schema';
reset lock_timeout;
