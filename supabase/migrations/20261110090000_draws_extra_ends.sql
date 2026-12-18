-- M31: R10a draws and extra ends. Operator-run only; see docs/r10-draws-plan.md v4.

set lock_timeout = '5s';

create function private.stage_allows_draws_v1(p_format text, p_config jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_format = 'round_robin' and p_config ->> 'allowDraws' = 'true', false);
$$;

create function private.guard_match_draw_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'done' and new.score_a = new.score_b
     and not coalesce((select private.stage_allows_draws_v1(stage.format::text, stage.config)
       from public.stages stage where stage.id = new.stage_id), false) then
    raise check_violation using message = 'matches_no_draw';
  end if;
  return new;
end;
$$;

create or replace function private.atomic_score_state_valid_v2(
  mode text,
  points_to_win integer,
  ends_limit integer,
  score_a integer,
  score_b integer,
  end_scores jsonb,
  match_status public.match_status,
  allow_complete_playing boolean default false,
  allow_draws boolean default false
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  item jsonb;
  a integer;
  b integer;
  total_a integer := 0;
  total_b integer := 0;
  count_ends integer := 0;
begin
  if mode is null or mode not in ('timed', 'open', 'ends')
     or points_to_win is null or points_to_win <= 0
     or score_a is null or score_b is null
     or score_a < 0 or score_b < 0
     or score_a > points_to_win or score_b > points_to_win
     or match_status not in ('playing', 'done') then
    return false;
  end if;

  if mode <> 'ends' or end_scores is null then
    if end_scores is not null then return false; end if;
    return match_status = 'playing' or score_a <> score_b or allow_draws;
  end if;

  if ends_limit is null or ends_limit <= 0
     or pg_catalog.jsonb_typeof(end_scores) <> 'array'
     or pg_catalog.jsonb_array_length(end_scores) > 1024 then
    return false;
  end if;

  for item in select value from pg_catalog.jsonb_array_elements(end_scores) as entry(value) loop
    count_ends := count_ends + 1;
    if pg_catalog.jsonb_typeof(item) <> 'array'
       or pg_catalog.jsonb_array_length(item) <> 2 then
      return false;
    end if;
    a := private.atomic_score_int_v1(item -> 0);
    b := private.atomic_score_int_v1(item -> 1);
    if a is null or b is null
       or not ((a between 1 and 6 and b = 0) or (b between 1 and 6 and a = 0)) then
      return false;
    end if;
    -- Extra ends exist only to break a tie after the configured limit.
    if count_ends > ends_limit and total_a <> total_b then return false; end if;
    total_a := total_a + a;
    total_b := total_b + b;
    if total_a > points_to_win or total_b > points_to_win then return false; end if;
  end loop;

  if total_a <> score_a or total_b <> score_b then return false; end if;

  if allow_draws and match_status = 'done' and count_ends >= ends_limit and total_a = total_b then
    return true;
  end if;

  if count_ends < ends_limit or total_a = total_b then
    return match_status = 'playing';
  end if;
  if match_status = 'done' then return true; end if;
  return allow_complete_playing;
end;
$$;

create function private.score_rank_block_v2(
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
    select *,array(select case c when 'pd' then pf-pa when 'pf' then pf when 'pr' then case when pa=0 then 'Infinity'::numeric else pf::numeric/pa end else coalesce((swiss_values->id::text->>c)::numeric,0) end from unnest(criteria) c where c<>'h2h') as swiss_order from lines
  ), ordered as (
    select *, dense_rank() over (order by
      case when step=0 then case when p_allow_draws then 3*won+drawn else won end
        when step=1 then (case when p_allow_draws then 3*won+drawn else won end)::numeric/nullif(played,0) end desc nulls last,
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
    return private.score_rank_block_v2(p_stage_id,p_group,p_ids,p_results,p_rule,next_step,p_allow_draws);
  end if;
  for bucket in select value from jsonb_array_elements(buckets) loop
    select array_agg(value::uuid) into part from jsonb_array_elements_text(bucket);
    answer := answer || private.score_rank_block_v2(p_stage_id,p_group,part,p_results,p_rule,
      case when (p_rule='diff-v1' or p_rule like 'swiss-v1:%') and step=1 then 5 else 1 end,p_allow_draws);
  end loop;
  return answer;
end;
$$;

revoke all on function private.stage_allows_draws_v1(text,jsonb) from public, anon, authenticated, service_role;

revoke all on function private.guard_match_draw_v1() from public, anon, authenticated, service_role;

revoke all on function private.atomic_score_state_valid_v2(text,integer,integer,integer,integer,jsonb,public.match_status,boolean,boolean) from public, anon, authenticated, service_role;

revoke all on function private.score_rank_block_v2(uuid,integer,uuid[],jsonb,text,integer,boolean) from public, anon, authenticated, service_role;

alter table public.matches drop constraint matches_no_draw;

create trigger guard_match_draw_v1
before insert or update of status, score_a, score_b on public.matches
for each row execute function private.guard_match_draw_v1();

create or replace function private.atomic_score_stage_plan_v1(
  p_stage_id uuid,
  p_target_id uuid,
  p_score_a integer,
  p_score_b integer,
  p_end_scores jsonb,
  p_status public.match_status,
  p_swaps jsonb,
  p_full_stage boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  graph jsonb;
  stage_matches public.matches[];
  ordered integer[];
  row_index integer;
  feeds jsonb;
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
  is_draw boolean;
  row_score_a integer;
  row_score_b integer;
  row_end_scores jsonb;
  row_status public.match_status;
  points_to_win integer;
  ends_limit integer;
  mode text;
begin
  select * into stage_row from public.stages where id = p_stage_id;
  if not found then return pg_catalog.jsonb_build_object('ok', false); end if;
  points_to_win := private.atomic_score_int_v1(stage_row.config -> 'pointsToWin');
  mode := stage_row.config #>> '{time,mode}';
  ends_limit := private.atomic_score_int_v1(stage_row.config #> '{time,endsLimit}');

  -- A normal RR/Swiss save has no dependent slots: fetch just its target.
  -- Full ranking (submitted advancement) and a roster swap must still inspect
  -- all results/slots, as in slice A. They opt in explicitly and load once.
  if stage_row.format in ('round_robin','swiss')
     and p_target_id is not null and not p_full_stage and p_swaps='{}'::jsonb then
    select coalesce(pg_catalog.array_agg(m),array[]::public.matches[]) into stage_matches
      from public.matches m where m.stage_id=p_stage_id and m.id=p_target_id;
    feeds := '{}'::jsonb;
  else
    select coalesce(pg_catalog.array_agg(m order by m.match_key,m.id),array[]::public.matches[])
      into stage_matches from public.matches m where m.stage_id=p_stage_id;
    graph := private.atomic_score_graph_rows_v1(p_stage_id,stage_matches);
    if graph -> 'ok' is distinct from 'true'::jsonb then return pg_catalog.jsonb_build_object('ok',false); end if;
    feeds := graph -> 'feeds';
  end if;
  ordered := private.atomic_score_topological_order_v1(stage_matches,feeds);
  if ordered is null then return pg_catalog.jsonb_build_object('ok',false); end if;
  foreach row_index in array ordered loop
      row_record := stage_matches[row_index];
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
      winner := null; loser := null; is_draw := false;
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
         and private.atomic_score_state_valid_v2(
           mode, points_to_win, ends_limit, row_score_a, row_score_b,
           row_end_scores, row_status, false, private.stage_allows_draws_v1(stage_row.format::text, stage_row.config)
         ) then
        if row_score_a > row_score_b then winner := a; loser := b;
        elsif row_score_b > row_score_a then winner := b; loser := a;
        else is_draw := true; end if;
      end if;
      outcomes := pg_catalog.jsonb_set(outcomes, array[row_record.match_key],
        pg_catalog.jsonb_build_object('winner', winner, 'loser', loser)
        || case when is_draw then pg_catalog.jsonb_build_object('draw', true) else '{}'::jsonb end);
      rows := rows || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'stage_id', row_record.stage_id,
        'match_id', row_record.id,
        'match_key', row_record.match_key,
        'old_a', row_record.team_a_id,
        'old_b', row_record.team_b_id,
        'new_a', a,
        'new_b', b));
  end loop;
  return pg_catalog.jsonb_build_object('ok', true, 'rows', rows, 'outcomes', outcomes);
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

create or replace function public.correct_match_score_v2(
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

create or replace function public.set_match_start_v1(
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
    if private.atomic_score_state_valid_v2(
      mode, points_to_win, ends_limit, 0, 0, null, 'playing', false, private.stage_allows_draws_v1(stage_row.format::text, stage_row.config)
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

create or replace function public.set_match_start_v2(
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
    if private.atomic_score_state_valid_v2(
      mode, points_to_win, ends_limit, 0, 0, null, 'playing', false, private.stage_allows_draws_v1(stage_row.format::text, stage_row.config)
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

  if p_format = 'group_double_elim' then
    if exists (
         select 1 from pg_catalog.jsonb_object_keys(p_config) as item(key)
         where item.key not in (
           'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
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
         'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
         'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
           'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'allowDraws'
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
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[])) <> 5
            + (case when p_config ? 'pairingRule' then 1 else 0 end)
            + (case when p_config ? 'groupMethod' then 1 else 0 end)
            + (case when p_config ? 'sameUnit' then 1 else 0 end)
            + (case when p_config ? 'allowDraws' then 1 else 0 end)
            + (case when p_config ? 'groupAdvanceCounts' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 1, 32)
      ))
     or (p_format = 'swiss' and (
        not (p_config ? 'roundCount')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
             <> 5 + (case when p_config ? 'pairingRule' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'roundCount', 1, 32)
      ))
     or (p_format = 'single_elim' and (
        not (p_config ? 'placementScope')
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
         <> 5
               + (case when p_config ? 'pairingRule' then 1 else 0 end)
               + (case when p_config ? 'byeRule' then 1 else 0 end)
               + (case when p_config ? 'tieMode' then 1 else 0 end)
        or not private.stage_plan_json_integer_v1(p_config -> 'placementScope', 1, 8)
      ))
     or (p_format = 'double_elim' and (
        not (p_config ?& array['grandFinal', 'placementScope'])
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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
        or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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

    if format_value = 'group_double_elim' then
      if exists (
           select 1 from pg_catalog.jsonb_object_keys(config) as item(key)
           where item.key not in (
             'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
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
           'format', 'pointsToWin', 'time', 'advanceCount', 'groupCount',
           'roundCount', 'grandFinal', 'placementScope', 'placementRule', 'tieMode', 'groupMethod', 'sameUnit', 'pairingRule', 'byeRule',
             'groupAdvanceCounts', 'tiebreakRule', 'crossGroupRule', 'finalRankingRule', 'allowDraws'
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
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[])) <> 5
            + (case when config ? 'pairingRule' then 1 else 0 end)
            + (case when config ? 'groupMethod' then 1 else 0 end)
            + (case when config ? 'sameUnit' then 1 else 0 end)
            + (case when config ? 'allowDraws' then 1 else 0 end)
            + (case when config ? 'groupAdvanceCounts' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'groupCount', 1, 32)
       ))
       or (format_value = 'swiss' and (
          not (config ? 'roundCount')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
               <> 5 + (case when config ? 'pairingRule' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'roundCount', 1, 32)
       ))
       or (format_value = 'single_elim' and (
          not (config ? 'placementScope')
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
             <> 5
                 + (case when config ? 'pairingRule' then 1 else 0 end)
                 + (case when config ? 'byeRule' then 1 else 0 end)
                 + (case when config ? 'tieMode' then 1 else 0 end)
          or not private.stage_plan_json_integer_v1(config -> 'placementScope', 1, 8)
       ))
       or (format_value = 'double_elim' and (
          not (config ?& array['grandFinal', 'placementScope'])
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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
          or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(config - array['tiebreakRule', 'crossGroupRule', 'finalRankingRule']::text[]))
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

reset lock_timeout;
