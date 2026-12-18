-- G4 (code name M45 in the plan; applied after M46): the organiser's own
-- finishing order of one round-robin / Swiss group.
-- Plan: docs/group-confirmation-plan.md "G4 細節" (data, RPCs, SQL ranking,
-- security review dispositions P2-1..P2-3, P3-1..P3-5, P4) and "G5 細節 →
-- 安全審查處置 P3-5" (format whitelist). Rollback (before any M46, M44 or M43
-- down): docs/rollback/manual-group-ranking-down-g4.sql.
--
-- A manual order is an INPUT of the ranking, not a special confirmation: when
-- a group has a manual row that is still valid, both engines (TS
-- computeStandings and SQL private.score_rank_block_v2 at step 0) output its
-- order instead of the automatic one. Valid (same rule on both sides):
--   * team_ids, as a set, equals the group's current teams, and
--   * the automatic ranking computed now, in canonical form, equals basis.
-- Canonical form: the automatic blocks in rank order, each block's team ids
-- (ties) sorted ascending. An invalid row stays stored and is simply not
-- applied; it applies again when the automatic ranking returns to its basis
-- (P3-4).
--
-- group_no (same as stage_group_confirmations):
--   round robin, groupCount > 1 -> 1..groupCount
--   round robin, one table       -> 0
--   Swiss                        -> 0
-- score_stage_ranking_v1 passes stage_entries.group_no (one-table round robin
-- 1, Swiss null): private.stage_manual_ranking_group_v1 maps it, by format and
-- not by value, to the manual row's group (0) and to the group handed to the
-- automatic ranking. P2-3 was reproduced (a one-table round robin's play-off
-- record is stored with group_no null, but the SQL ranking looked it up with
-- group_no 1 and ignored it), so a one-table stage now ranks with null; that
-- is the only change to the automatic SQL output when no manual row exists.
--
-- Not changed: score_stage_ranking_v1, score_qualifiers_v1 and every scoring,
-- correction and advancement RPC. score_rank_block_v2 keeps its signature,
-- attributes and ACL; its M43 body moves verbatim to
-- private.score_rank_block_auto_v1 (recursion renamed).
set lock_timeout = '5s';

-- 0. Precheck: M46 applied, G4 not applied, and the three bodies this file
--    replaces are the ones it was written against (md5 of prosrc from the
--    local database at 20261123090000).
do $g4_precheck$
begin
  if to_regclass('public.stage_group_confirmations') is null
     or to_regclass('private.m46_legacy_backfill') is null
     or to_regclass('public.stage_group_manual_rankings') is not null then
    raise exception using errcode = '55000', message = 'g4_precheck_failed',
      detail = 'G4 needs M44 and M46 applied and G4 not yet applied.';
  end if;
  if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('private.score_rank_block_v2(uuid,integer,uuid[],jsonb,text,integer,boolean)'))
       is distinct from '77c7ced748190776c7474659c4854267'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('public.get_public_board_v1(text)'))
       is distinct from '0b5485bced7ff6d127c45c3c37996b22'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('public.cancel_tournament(uuid,bigint,text)'))
       is distinct from 'cac44ca437ba478ab2c8785417bf332f' then
    raise exception using errcode = '55000', message = 'g4_precheck_failed',
      detail = 'A function G4 replaces is not the M43 / M44 body.';
  end if;
end;
$g4_precheck$;

-- 1. Table ---------------------------------------------------------------------
create table public.stage_group_manual_rankings (
  tournament_id  uuid not null,
  stage_id       uuid not null,
  group_no       integer not null,
  -- The manual order, first place first; no ties.
  team_ids       uuid[] not null,
  -- The automatic ranking when the order was set, canonical:
  -- [["<uuid>", ...], ...] blocks in rank order, ids in a block ascending.
  basis          jsonb not null,
  created_by     uuid not null,
  created_at     timestamptz not null,
  primary key (stage_id, group_no),
  constraint stage_group_manual_rankings_stage_fk
    foreign key (stage_id, tournament_id)
    references public.stages (id, tournament_id) on delete cascade,
  constraint stage_group_manual_rankings_group_no_check
    check (group_no between 0 and 32),
  constraint stage_group_manual_rankings_team_ids_check
    check (
      pg_catalog.array_ndims(team_ids) = 1
      and pg_catalog.array_lower(team_ids, 1) = 1
      and pg_catalog.cardinality(team_ids) between 1 and 1024
      and pg_catalog.array_position(team_ids, null) is null
    ),
  constraint stage_group_manual_rankings_basis_check
    check (
      pg_catalog.jsonb_typeof(basis) = 'array'
      and pg_catalog.jsonb_array_length(basis) >= 1
      and pg_catalog.octet_length(basis::text) <= 65536
    )
);

create index stage_group_manual_rankings_tournament_idx
  on public.stage_group_manual_rankings (tournament_id, stage_id, group_no);

alter table public.stage_group_manual_rankings owner to postgres;
alter table public.stage_group_manual_rankings enable row level security;

-- Read only, owner only (same as stage_group_confirmations). Writes go through
-- the SECURITY DEFINER RPCs below; the public reads the rows only through
-- get_public_board_v1 (no created_by).
create policy stage_group_manual_rankings_owner_select
  on public.stage_group_manual_rankings
  for select to authenticated
  using (private.owns_tournament(tournament_id));

revoke all on table public.stage_group_manual_rankings
  from public, anon, authenticated, service_role;
grant select on table public.stage_group_manual_rankings to authenticated;

-- 2. Helpers (postgres only) ----------------------------------------------------

-- The one group mapping used by the ranking wrapper and by the basis check of
-- set_stage_group_manual_ranking_v1. For round robin / Swiss only (no row
-- otherwise, i.e. both null):
--   manual_group: the stage_group_manual_rankings.group_no of p_group;
--   auto_group:   the group handed to score_rank_block_auto_v1.
-- One table (Swiss, or round robin whose groupCount is not an integer 2..32;
-- same as 20261009090000_stage_tiebreak_rules.sql:1199-1204): 0 and null,
-- whatever p_group is. Grouped round robin: p_group for both.
create function private.stage_manual_ranking_group_v1(
  p_format text,
  p_config jsonb,
  p_group integer,
  out manual_group integer,
  out auto_group integer
)
language sql
immutable
set search_path = ''
as $$
  select
    case when layout.one_table then 0 else p_group end,
    case when layout.one_table then null else p_group end
  from (
    select p_format = 'swiss'
      or not private.stage_plan_json_integer_v1(p_config -> 'groupCount', 2, 32) as one_table
  ) as layout
  where p_format in ('round_robin', 'swiss')
$$;

alter function private.stage_manual_ranking_group_v1(text, jsonb, integer) owner to postgres;
revoke all on function private.stage_manual_ranking_group_v1(text, jsonb, integer)
  from public, anon, authenticated, service_role;

-- The group's teams and the "submitted" freeze: the M44 bodies of
-- private.stage_group_confirmation_teams_v1 and
-- private.stage_group_confirmation_submitted_v1
-- (20261122090000_group_confirmation.sql:111-180), byte for byte (the pgTAP
-- compares md5 of prosrc), under G4's own names. G4 keeps its own copies
-- because no function outside G2/G5 may reference the confirmation objects
-- (supabase/tests/final_confirmation_test.sql), and because M46 down / M44
-- down redefine or drop the originals. Round robin and Swiss only, where the
-- M46 version of the teams helper is the M44 one.
create function private.stage_manual_ranking_teams_v1(
  p_stage_id uuid,
  p_group_count integer,
  p_group_no integer
)
returns uuid[]
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(team.team_id order by team.team_id), array[]::uuid[])
  from (
    select entry.team_id from public.stage_entries as entry
    where entry.stage_id = p_stage_id
    union
    select match_row.team_a_id from public.matches as match_row
    where match_row.stage_id = p_stage_id and match_row.team_a_id is not null
    union
    select match_row.team_b_id from public.matches as match_row
    where match_row.stage_id = p_stage_id and match_row.team_b_id is not null
  ) as team
  where p_group_count is not null
    and p_group_no is not null
    and ((p_group_count = 0 and p_group_no = 0)
      or (p_group_count > 0 and p_group_no between 1 and p_group_count))
    and private.advancement_override_team_group_v1(p_stage_id, team.team_id)
      = case when p_group_count = 0 then 1 else p_group_no end
$$;

alter function private.stage_manual_ranking_teams_v1(uuid, integer, integer) owner to postgres;
revoke all on function private.stage_manual_ranking_teams_v1(uuid, integer, integer)
  from public, anon, authenticated, service_role;

create function private.stage_manual_ranking_submitted_v1(p_stage_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
      select 1
      from public.stages as stage
      join public.stages as later
        on later.tournament_id = stage.tournament_id
       and later.division_id = stage.division_id
       and later.stage_order > stage.stage_order
      join public.stage_entries as entry on entry.stage_id = later.id
      where stage.id = p_stage_id
    )
    or exists (
      select 1
      from public.stages as stage
      join public.stages as later
        on later.tournament_id = stage.tournament_id
       and later.division_id = stage.division_id
       and later.stage_order > stage.stage_order
      join public.matches as match_row on match_row.stage_id = later.id
      where stage.id = p_stage_id
        and (match_row.status <> 'pending'
          or match_row.score_a is not null
          or match_row.score_b is not null
          or match_row.end_scores is not null
          or match_row.actual_started_at is not null)
    )
$$;

alter function private.stage_manual_ranking_submitted_v1(uuid) owner to postgres;
revoke all on function private.stage_manual_ranking_submitted_v1(uuid)
  from public, anon, authenticated, service_role;

-- Canonical form of a block list: block order kept, ids in each block sorted
-- (as uuid, i.e. ascending lowercase text) and written as lowercase text.
-- Only for block lists already known to hold uuid strings (P3-2).
create function private.stage_manual_ranking_canonical_v1(p_blocks jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(
      (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb((member.value #>> '{}')::uuid::text)
                order by (member.value #>> '{}')::uuid)
       from pg_catalog.jsonb_array_elements(block.value) as member)
      order by block.ordinality), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements(p_blocks) with ordinality as block(value, ordinality)
$$;

alter function private.stage_manual_ranking_canonical_v1(jsonb) owner to postgres;
revoke all on function private.stage_manual_ranking_canonical_v1(jsonb)
  from public, anon, authenticated, service_role;

-- 3. SQL ranking -----------------------------------------------------------------
-- 3a. The M43 score_rank_block_v2 body (20261121090000_ratio_tiebreak.sql:4-85)
--     verbatim, renamed, recursing into itself.
create function private.score_rank_block_auto_v1(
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
    return private.score_rank_block_auto_v1(p_stage_id,p_group,p_ids,p_results,p_rule,next_step,p_allow_draws);
  end if;
  for bucket in select value from jsonb_array_elements(buckets) loop
    select array_agg(value::uuid) into part from jsonb_array_elements_text(bucket);
    answer := answer || private.score_rank_block_auto_v1(p_stage_id,p_group,part,p_results,p_rule,
      case when p_rule='ratio-v1' then 5 when (p_rule='diff-v1' or p_rule like 'swiss-v1:%') and step=1 then 5 else 1 end,p_allow_draws);
  end loop;
  return answer;
end;
$$;

alter function private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean) owner to postgres;

revoke all on function private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean)
  from public, anon, authenticated, service_role;

-- 3b. score_rank_block_v2 becomes a thin wrapper (same signature, attributes
--     and ACL). Any step other than 0 is forwarded unchanged. Step 0 is the
--     whole group (its only caller is score_stage_ranking_v1,
--     20261110090000_draws_extra_ends.sql:1518; the recursion never passes 0):
--     rank automatically with the mapped group, then return the manual order
--     as one-team blocks when the group's manual row is valid.
create or replace function private.score_rank_block_v2(
  p_stage_id uuid, p_group integer, p_ids uuid[], p_results jsonb,
  p_rule text, p_step integer default 0, p_allow_draws boolean default false
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_format text;
  v_config jsonb;
  v_manual_group integer;
  v_auto_group integer;
  v_blocks jsonb;
  v_team_ids uuid[];
  v_basis jsonb;
begin
  if p_step is distinct from 0 then
    return private.score_rank_block_auto_v1(p_stage_id,p_group,p_ids,p_results,p_rule,p_step,p_allow_draws);
  end if;

  select stage.format::text, stage.config
  into v_format, v_config
  from public.stages as stage
  where stage.id = p_stage_id;

  if v_format is null or v_format not in ('round_robin', 'swiss') then
    return private.score_rank_block_auto_v1(p_stage_id,p_group,p_ids,p_results,p_rule,p_step,p_allow_draws);
  end if;

  select mapped.manual_group, mapped.auto_group
  into v_manual_group, v_auto_group
  from private.stage_manual_ranking_group_v1(v_format, v_config, p_group) as mapped;

  v_blocks := private.score_rank_block_auto_v1(p_stage_id,v_auto_group,p_ids,p_results,p_rule,0,p_allow_draws);

  select manual.team_ids, manual.basis
  into v_team_ids, v_basis
  from public.stage_group_manual_rankings as manual
  where manual.stage_id = p_stage_id
    and manual.group_no = v_manual_group;

  if v_team_ids is not null
     and pg_catalog.cardinality(v_team_ids) = pg_catalog.cardinality(p_ids)
     and array(select item from pg_catalog.unnest(v_team_ids) as item order by item)
       = array(select item from pg_catalog.unnest(p_ids) as item order by item)
     and private.stage_manual_ranking_canonical_v1(v_blocks) = v_basis then
    return (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(listed.item) order by listed.position)
      from pg_catalog.unnest(v_team_ids) with ordinality as listed(item, position)
    );
  end if;

  return v_blocks;
end;
$$;

revoke all on function private.score_rank_block_v2(uuid,integer,uuid[],jsonb,text,integer,boolean)
  from public, anon, authenticated, service_role;

-- 3c. The stage's decided results in the jsonb shape score_rank_block_* reads:
--     the `results` query of score_stage_ranking_v1
--     (20261110090000_draws_extra_ends.sql:1485, 1503-1512) without a pending
--     correction (no target match). Null when the stage graph cannot resolve.
create function private.score_stage_results_v1(p_stage_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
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
  return results;
end;
$$;

alter function private.score_stage_results_v1(uuid) owner to postgres;
revoke all on function private.score_stage_results_v1(uuid)
  from public, anon, authenticated, service_role;

-- 4a. Set ----------------------------------------------------------------------
-- Returns {"status": "ok", "revision": n} or {"status": <failure>}:
-- not_found, invalid_transaction_state, stale_revision, not_published,
-- invalid_format, invalid_group, advancement_submitted, invalid_ranking
-- (p_team_ids or the shape of p_basis), basis_mismatch (p_basis is not the
-- group's automatic ranking now, computed here, P2-1).
create function public.set_stage_group_manual_ranking_v1(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_stage_id uuid,
  p_group_no integer,
  p_team_ids uuid[],
  p_basis jsonb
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
  v_one_table boolean;
  v_auto_group integer;
  v_group_count integer;
  v_group_teams uuid[];
  v_group_size integer;
  v_team_ids uuid[];
  v_block jsonb;
  v_member jsonb;
  v_member_id uuid;
  v_seen uuid[] := array[]::uuid[];
  v_basis jsonb;
  v_results jsonb;
  v_auto jsonb;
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

  -- 2. The stage: round robin or Swiss only (a whitelist, not the G2/G5
  --    group-count helper, G5 P3-5), and the group.
  select stage.format::text, stage.config
  into v_format, v_config
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id;

  if v_format is null then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;
  if v_format not in ('round_robin', 'swiss') then
    return pg_catalog.jsonb_build_object('status', 'invalid_format');
  end if;

  -- One table (group 0) or grouped (1..groupCount), decided by the shared
  -- mapping: a one-table stage hands null to the automatic ranking.
  select mapped.auto_group is null
  into v_one_table
  from private.stage_manual_ranking_group_v1(v_format, v_config, 1) as mapped;
  v_group_count := case
    when v_one_table then 0
    else (v_config ->> 'groupCount')::numeric::integer
  end;
  if p_group_no is null
     or not ((v_group_count = 0 and p_group_no = 0)
       or (v_group_count > 0 and p_group_no between 1 and v_group_count)) then
    return pg_catalog.jsonb_build_object('status', 'invalid_group');
  end if;
  select mapped.auto_group
  into v_auto_group
  from private.stage_manual_ranking_group_v1(v_format, v_config, p_group_no) as mapped;

  -- The group's teams, found as G2 finds them (sorted, G2's body).
  v_group_teams := private.stage_manual_ranking_teams_v1(p_stage_id, v_group_count, p_group_no);
  v_group_size := pg_catalog.cardinality(v_group_teams);
  if v_group_size = 0 then
    return pg_catalog.jsonb_build_object('status', 'invalid_group');
  end if;

  -- 3. Frozen once advancement out of this stage was submitted (G2's test, G2's body).
  if private.stage_manual_ranking_submitted_v1(p_stage_id) then
    return pg_catalog.jsonb_build_object('status', 'advancement_submitted');
  end if;

  -- 4. p_team_ids: one dimension, length checked first, no null, no repeat,
  --    exactly the group's teams; stored 1-based (P3-5).
  if p_team_ids is null
     or pg_catalog.array_ndims(p_team_ids) is distinct from 1
     or pg_catalog.cardinality(p_team_ids) <> v_group_size
     or pg_catalog.array_position(p_team_ids, null) is not null
     or array(select item from pg_catalog.unnest(p_team_ids) as item order by item)
        is distinct from v_group_teams then
    return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
  end if;
  v_team_ids := array(
    select listed.item
    from pg_catalog.unnest(p_team_ids) with ordinality as listed(item, position)
    order by listed.position
  );

  -- 5. p_basis: [[uuid string, ...], ...], no empty block, no team twice,
  --    every team of the group once; rebuilt canonical (P3-5, P3-2).
  if p_basis is null
     or pg_catalog.jsonb_typeof(p_basis) <> 'array'
     or pg_catalog.octet_length(p_basis::text) > 65536
     or pg_catalog.jsonb_array_length(p_basis) not between 1 and v_group_size then
    return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
  end if;
  for v_block in select element.value from pg_catalog.jsonb_array_elements(p_basis) as element
  loop
    if pg_catalog.jsonb_typeof(v_block) <> 'array'
       or pg_catalog.jsonb_array_length(v_block) < 1 then
      return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
    end if;
    for v_member in select element.value from pg_catalog.jsonb_array_elements(v_block) as element
    loop
      if pg_catalog.jsonb_typeof(v_member) <> 'string'
         or (v_member #>> '{}') !~*
           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
      end if;
      v_member_id := (v_member #>> '{}')::uuid;
      if v_member_id = any(v_seen) or not (v_member_id = any(v_group_teams)) then
        return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
      end if;
      v_seen := pg_catalog.array_append(v_seen, v_member_id);
    end loop;
  end loop;
  if pg_catalog.cardinality(v_seen) <> v_group_size then
    return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
  end if;
  v_basis := private.stage_manual_ranking_canonical_v1(p_basis);

  -- 6. The basis must be the group's automatic ranking now, computed from this
  --    stage's decided results for this group only (P2-1); no completion check
  --    (P4-2), other groups may still be playing.
  v_results := private.score_stage_results_v1(p_stage_id);
  if v_results is null then
    return pg_catalog.jsonb_build_object('status', 'basis_mismatch');
  end if;
  v_auto := private.stage_manual_ranking_canonical_v1(
    private.score_rank_block_auto_v1(p_stage_id, v_auto_group, v_group_teams, v_results,
      coalesce(v_config ->> 'tiebreakRule', 'diff-v1'), 0,
      private.stage_allows_draws_v1(v_format, v_config)));
  if v_auto is distinct from v_basis then
    return pg_catalog.jsonb_build_object('status', 'basis_mismatch');
  end if;

  -- 7. Write or overwrite, and bump.
  insert into public.stage_group_manual_rankings as manual (
    tournament_id, stage_id, group_no, team_ids, basis, created_by, created_at
  ) values (
    p_tournament_id, p_stage_id, p_group_no, v_team_ids, v_basis,
    (select auth.uid()), pg_catalog.clock_timestamp()
  )
  on conflict (stage_id, group_no) do update
  set team_ids = excluded.team_ids,
      basis = excluded.basis,
      created_by = excluded.created_by,
      created_at = excluded.created_at;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001',
      message = 'set_stage_group_manual_ranking_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object('status', 'ok', 'revision', next_revision);
end;
$$;

alter function public.set_stage_group_manual_ranking_v1(uuid, bigint, uuid, integer, uuid[], jsonb) owner to postgres;
revoke all on function public.set_stage_group_manual_ranking_v1(uuid, bigint, uuid, integer, uuid[], jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.set_stage_group_manual_ranking_v1(uuid, bigint, uuid, integer, uuid[], jsonb)
  to authenticated;

-- 4b. Clear --------------------------------------------------------------------
create function public.clear_stage_group_manual_ranking_v1(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_stage_id uuid,
  p_group_no integer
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
  v_one_table boolean;
  v_group_count integer;
  affected integer;
begin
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

  select stage.format::text, stage.config
  into v_format, v_config
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id;

  if v_format is null then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;
  if v_format not in ('round_robin', 'swiss') then
    return pg_catalog.jsonb_build_object('status', 'invalid_format');
  end if;

  -- The number only (a stored row may outlive its group's teams).
  select mapped.auto_group is null
  into v_one_table
  from private.stage_manual_ranking_group_v1(v_format, v_config, 1) as mapped;
  v_group_count := case
    when v_one_table then 0
    else (v_config ->> 'groupCount')::numeric::integer
  end;
  if p_group_no is null
     or not ((v_group_count = 0 and p_group_no = 0)
       or (v_group_count > 0 and p_group_no between 1 and v_group_count)) then
    return pg_catalog.jsonb_build_object('status', 'invalid_group');
  end if;

  if private.stage_manual_ranking_submitted_v1(p_stage_id) then
    return pg_catalog.jsonb_build_object('status', 'advancement_submitted');
  end if;

  delete from public.stage_group_manual_rankings as manual
  where manual.stage_id = p_stage_id
    and manual.group_no = p_group_no
    and manual.tournament_id = p_tournament_id;
  get diagnostics affected = row_count;
  if affected = 0 then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001',
      message = 'clear_stage_group_manual_ranking_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object('status', 'ok', 'revision', next_revision);
end;
$$;

alter function public.clear_stage_group_manual_ranking_v1(uuid, bigint, uuid, integer) owner to postgres;
revoke all on function public.clear_stage_group_manual_ranking_v1(uuid, bigint, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.clear_stage_group_manual_ranking_v1(uuid, bigint, uuid, integer)
  to authenticated;

-- 5. get_public_board_v1 -------------------------------------------------------
-- M44 (20261122090000_group_confirmation.sql:497-699) verbatim plus one array
-- key, group_manual_rankings: one element per row of this tournament with
-- exactly basis, group_no, stage_id, team_ids (ordered by stage_id, group_no;
-- [] when none). Never created_by or tournament_id. The board has twelve keys.
create or replace function public.get_public_board_v1(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_board jsonb;
begin
  if p_slug is null or pg_catalog.length(p_slug) > 64 or p_slug !~ '^[a-z0-9-]{6,64}$' then
    return null;
  end if;

  select pg_catalog.jsonb_build_object(
    -- TEAM_COLUMNS, src/lib/teams/repository.ts:44-45.
    'teams', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', team.id,
          'division_id', team.division_id,
          'name', team.name,
          'org', team.org,
          'seed', team.seed,
          'team_no', team.team_no,
          'leader', team.leader,
          'manager', team.manager,
          'coach', team.coach,
          'member_1', team.member_1,
          'member_2', team.member_2,
          'member_3', team.member_3,
          'member_4', team.member_4
        ) order by team.team_no, team.division_id, team.id), '[]'::jsonb)
      from public.teams as team
      where team.tournament_id = tournament.id
    ),
    -- STAGE_COLUMNS, src/lib/stages/repository.ts:51.
    'stages', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', stage.id,
          'division_id', stage.division_id,
          'stage_order', stage.stage_order,
          'name', stage.name,
          'format', stage.format,
          'config', stage.config,
          'status', stage.status
        ) order by stage.stage_order, stage.division_id, stage.id), '[]'::jsonb)
      from public.stages as stage
      where stage.tournament_id = tournament.id
    ),
    -- STAGE_ENTRY_COLUMNS, src/lib/stages/repository.ts:61.
    'stage_entries', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'stage_id', entry.stage_id,
          'team_id', entry.team_id,
          'group_no', entry.group_no,
          'seed_in_stage', entry.seed_in_stage
        ) order by entry.stage_id, entry.group_no, entry.seed_in_stage, entry.team_id), '[]'::jsonb)
      from public.stage_entries as entry
      where entry.tournament_id = tournament.id
    ),
    -- MATCH_COLUMNS, src/lib/stages/repository.ts:55-56 (no end_scores).
    'matches', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', game.id,
          'stage_id', game.stage_id,
          'match_key', game.match_key,
          'round_no', game.round_no,
          'group_no', game.group_no,
          'team_a_id', game.team_a_id,
          'team_b_id', game.team_b_id,
          'score_a', game.score_a,
          'score_b', game.score_b,
          'match_no', game.match_no,
          'court_no', game.court_no,
          'scheduled_at', game.scheduled_at,
          'actual_started_at', game.actual_started_at,
          'exact_time', game.exact_time,
          'conditional', game.conditional,
          'status', game.status
        ) order by game.round_no, game.match_key, game.stage_id, game.id), '[]'::jsonb)
      from public.matches as game
      where game.tournament_id = tournament.id
    ),
    -- DIVISION_COLUMNS, src/lib/divisions/repository.ts:50-51, with the two
    -- embedded lists nested in the `DivisionRow` shape (plan R3).
    'divisions', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', division.id,
          'division_order', division.division_order,
          'name', division.name,
          'team_cap', division.team_cap,
          'play_format', division.play_format,
          'play_format_custom', division.play_format_custom,
          'target_distance_min', division.target_distance_min,
          'target_distance_max', division.target_distance_max,
          'division_courts', (
            select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'court_no', division_court.court_no
              )), '[]'::jsonb)
            from public.division_courts as division_court
            where division_court.division_id = division.id
              and division_court.tournament_id = tournament.id
          ),
          'division_days', (
            select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'event_day_id', division_day.event_day_id,
                'start_minute', division_day.start_minute,
                'end_minute', division_day.end_minute,
                'window_no', division_day.window_no
              )), '[]'::jsonb)
            from public.division_days as division_day
            where division_day.division_id = division.id
              and division_day.tournament_id = tournament.id
          )
        ) order by division.division_order), '[]'::jsonb)
      from public.divisions as division
      where division.tournament_id = tournament.id
    ),
    -- DAY_COLUMNS, src/lib/divisions/repository.ts:40.
    'event_days', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', event_day.id,
          'day_date', event_day.day_date,
          'day_order', event_day.day_order,
          'start_minute', event_day.start_minute,
          'end_minute', event_day.end_minute,
          'breaks', event_day.breaks
        ) order by event_day.day_order), '[]'::jsonb)
      from public.event_days as event_day
      where event_day.tournament_id = tournament.id
    ),
    -- COURT_COLUMNS, src/lib/divisions/repository.ts:42.
    'courts', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', court.id,
          'court_no', court.court_no,
          'name', court.name
        ) order by court.court_no), '[]'::jsonb)
      from public.courts as court
      where court.tournament_id = tournament.id
    ),
    -- PUBLIC_COLUMNS, src/lib/stages/tie-resolutions.ts:29 (no note, created_by).
    'tie_resolutions', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', resolution.id,
          'stage_id', resolution.stage_id,
          'group_no', resolution.group_no,
          'scope', resolution.scope,
          'team_ids', resolution.team_ids,
          'method', resolution.method,
          'created_at', resolution.created_at
        ) order by resolution.created_at, resolution.id), '[]'::jsonb)
      from public.stage_tie_resolutions as resolution
      where resolution.tournament_id = tournament.id
    ),
    -- PUBLIC_COLUMNS, src/lib/stages/advancement-overrides.ts:30 (no created_by).
    'advancement_overrides', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'stage_id', override_row.stage_id,
          'team_id', override_row.team_id,
          'kind', override_row.kind,
          'replacement_team_id', override_row.replacement_team_id,
          'created_at', override_row.created_at
        ) order by override_row.created_at, override_row.team_id, override_row.stage_id), '[]'::jsonb)
      from public.stage_advancement_overrides as override_row
      where override_row.tournament_id = tournament.id
    ),
    -- COLUMNS, src/lib/divisions/award-settings.ts:17.
    'award_settings', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'division_id', award.division_id,
          'award_places', award.award_places
        ) order by award.division_id), '[]'::jsonb)
      from public.division_award_settings as award
      where award.tournament_id = tournament.id
    ),
    -- M44 (G2): group confirmations. Never confirmed_by or tournament_id.
    -- A legacy marker carries "legacy": true and "ranking": null.
    'group_confirmations', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'stage_id', confirmation.stage_id,
          'group_no', confirmation.group_no,
          'ranking', confirmation.ranking,
          'legacy', confirmation.legacy,
          'confirmed_at', confirmation.confirmed_at
        ) order by confirmation.stage_id, confirmation.group_no), '[]'::jsonb)
      from public.stage_group_confirmations as confirmation
      where confirmation.tournament_id = tournament.id
    ),
    -- G4: manual group orders. Never created_by or tournament_id; the TS
    -- engine decides whether a row still applies (basis, team set).
    'group_manual_rankings', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'stage_id', manual.stage_id,
          'group_no', manual.group_no,
          'team_ids', manual.team_ids,
          'basis', manual.basis
        ) order by manual.stage_id, manual.group_no), '[]'::jsonb)
      from public.stage_group_manual_rankings as manual
      where manual.tournament_id = tournament.id
    )
  )
  into v_board
  from public.tournaments as tournament
  where tournament.public_slug = p_slug
    and tournament.is_public;

  return v_board;
end;
$$;

revoke all on function public.get_public_board_v1(text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_public_board_v1(text)
  to anon, authenticated;

-- 6. cancel_tournament ------------------------------------------------------------
-- M44 (20261122090000_group_confirmation.sql:705-876) verbatim plus one
-- deletion: the manual orders go with the entries and matches they ordered.
create or replace function public.cancel_tournament(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_confirm_name text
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
  current_name text;
  current_is_public boolean;
  current_published_at timestamptz;
  matches_snapshot jsonb;
  entries_snapshot jsonb;
  cleared_match_count integer;
  scored_match_count integer;
begin
  -- Keep the same owner-before-lock ordering as publish_tournament.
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

  select tournament.name, tournament.is_public, tournament.published_at
  into current_name, current_is_public, current_published_at
  from public.tournaments as tournament
  where tournament.id = p_tournament_id;

  if not current_is_public or current_published_at is null then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'not_published'
    );
  end if;

  if p_confirm_name is distinct from current_name then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'confirm_mismatch'
    );
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(match_row) order by match_row.id),
    '[]'::jsonb
  )
  into matches_snapshot
  from public.matches as match_row
  where match_row.tournament_id = p_tournament_id;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry_row)
      order by entry_row.stage_id, entry_row.team_id),
    '[]'::jsonb
  )
  into entries_snapshot
  from public.stage_entries as entry_row
  where entry_row.tournament_id = p_tournament_id;

  cleared_match_count := pg_catalog.jsonb_array_length(matches_snapshot);

  select pg_catalog.count(*)::integer
  into scored_match_count
  from public.matches as match_row
  where match_row.tournament_id = p_tournament_id
    and (match_row.score_a is not null
      or match_row.score_b is not null
      or match_row.end_scores is not null);

  insert into public.tournament_cancellations (
    tournament_id,
    actor,
    cleared_match_count,
    scored_match_count,
    matches_snapshot,
    entries_snapshot
  ) values (
    p_tournament_id,
    (select auth.uid()),
    cleared_match_count,
    scored_match_count,
    matches_snapshot,
    entries_snapshot
  );

  -- M13: cancellation clears all public push state before re-publication.
  delete from public.push_subscriptions as subscription where subscription.tournament_id = p_tournament_id;
  delete from public.push_outbox as outbox where outbox.tournament_id = p_tournament_id;
  delete from public.announcements as announcement where announcement.tournament_id = p_tournament_id;

  delete from public.matches as match_row
  where match_row.tournament_id = p_tournament_id;

  delete from public.stage_entries as entry_row
  where entry_row.tournament_id = p_tournament_id;

  -- M7 (#19): a re-published tournament must not inherit old play-offs.
  delete from public.stage_tie_resolutions as resolution
  where resolution.tournament_id = p_tournament_id;

  -- M14 (#168): a re-published tournament must not inherit old overrides.
  delete from public.stage_advancement_overrides as override_row
  where override_row.tournament_id = p_tournament_id;

  -- M44 (G2): a re-published tournament must not inherit old group confirmations.
  delete from public.stage_group_confirmations as confirmation
  where confirmation.tournament_id = p_tournament_id;

  -- G4: a re-published tournament must not inherit old manual group orders.
  delete from public.stage_group_manual_rankings as manual
  where manual.tournament_id = p_tournament_id;

  update public.tournaments as tournament
  set published_at = null,
      is_public = false
  where tournament.id = p_tournament_id;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);

  return pg_catalog.jsonb_build_object(
    'version', 1,
    'ok', true,
    'revision', next_revision,
    'clearedMatchCount', cleared_match_count,
    'scoredMatchCount', scored_match_count
  );
end;
$$;

revoke execute on function public.cancel_tournament(uuid,bigint,text) from public, anon, service_role;
grant execute on function public.cancel_tournament(uuid,bigint,text) to authenticated;

notify pgrst, 'reload schema';

reset lock_timeout;
