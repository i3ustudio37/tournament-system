-- M46 (G5): final placements confirmed by the organiser.
-- Plan: docs/group-confirmation-plan.md "G5 細節" (資料庫, 安全審查處置 P2-1,
-- P2-2, P3-1..P3-5, P4). Rollback: docs/rollback/final-confirmation-down-m46.sql
-- (before any M44 down).
--
-- Extends M44 (20261122090000_group_confirmation.sql) with `create or replace`;
-- every body below is the M44 body verbatim except the lines marked "M46":
--   * stage_group_confirmation_group_count_v1: single_elim / double_elim -> 0
--     (one table, group_no 0).
--   * stage_group_confirmation_teams_v1 (same signature): for those two formats,
--     every team with an entry in the stage, whatever the entry's group_no.
--   * confirm_stage_group_v1: those two formats only when the stage is its
--     division's last stage (no stage row of the same division_id with a larger
--     stage_order, drawn or not), else invalid_format; the ranking may be a
--     subset (1..N rows, rank 1..N, ties allowed), as for group double elim.
-- unconfirm_stage_group_v1, stage_group_confirmation_submitted_v1,
-- get_public_board_v1 and cancel_tournament are not touched.
--
-- "G2 confirmable" (round robin, Swiss, group double elim: advancement
-- precondition, rank-change guard) and "G5 final" (last stage, single_elim or
-- double_elim) stay two separate judgements: nothing here reads or changes the
-- advancement, scoring, correction or ranking functions.
--
-- Legacy backfill (P2-1, P4): a marker row (legacy, no ranking, no author) for
-- every last stage of a published tournament whose event days are all before
-- today in Asia/Taipei and that has at least one scored `done` match: one row
-- (group_no 0) for single_elim / double_elim, one row per group with teams for
-- round robin / Swiss / group double elim. Existing rows win (on conflict do
-- nothing). The rows written are listed in private.m46_legacy_backfill so the
-- down script removes exactly them (P3-2). SQL does not judge completion; the
-- TS side shows a marker only while the stage is complete.
set lock_timeout = '5s';

-- 0. M44 must be applied, with the bodies this migration replaces (md5 of
--    prosrc from the local database at M44).
do $m46_precheck$
begin
  if to_regclass('public.stage_group_confirmations') is null
     or to_regclass('private.m46_legacy_backfill') is not null then
    raise exception using errcode = '55000', message = 'm46_precheck_failed',
      detail = 'M46 needs M44 applied and M46 not yet applied.';
  end if;
  if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('private.stage_group_confirmation_group_count_v1(text,jsonb)'))
       is distinct from 'd7e4bef788793e09825c3d2e1415694e'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('private.stage_group_confirmation_teams_v1(uuid,integer,integer)'))
       is distinct from 'b30b8ad88a7dae3b86fa3c2d228a4ad0'
     or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
      where oid = to_regprocedure('public.confirm_stage_group_v1(uuid,bigint,uuid,integer,jsonb)'))
       is distinct from '5c85722f2fa93b6128bea5ac570f0d1a' then
    raise exception using errcode = '55000', message = 'm46_precheck_failed',
      detail = 'A function M46 replaces is not the M44 body.';
  end if;
end;
$m46_precheck$;

-- 1. Helpers ---------------------------------------------------------------------

-- Number of confirmable groups of a stage: 0 for one table (round robin with
-- one group, Swiss, and since M46 single / double elimination), n for a grouped
-- stage, null for any other format. Whether an elimination stage is its
-- division's last stage is checked by confirm_stage_group_v1, not here.
create or replace function private.stage_group_confirmation_group_count_v1(
  p_format text,
  p_config jsonb
)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_format = 'swiss' then 0
    when p_format = 'round_robin' then
      case
        when private.stage_plan_json_integer_v1(p_config -> 'groupCount', 2, 32)
          then (p_config ->> 'groupCount')::numeric::integer
        else 0
      end
    when p_format = 'group_double_elim' then
      case
        when private.stage_plan_json_integer_v1(p_config -> 'groupCount', 1, 32)
          then (p_config ->> 'groupCount')::numeric::integer
        else 1
      end
    -- M46 (G5): final placements of an elimination stage, one table.
    when p_format in ('single_elim', 'double_elim') then 0
    else null
  end
$$;

alter function private.stage_group_confirmation_group_count_v1(text, jsonb) owner to postgres;
revoke all on function private.stage_group_confirmation_group_count_v1(text, jsonb)
  from public, anon, authenticated, service_role;

-- The teams of one group (sorted), for a stage whose group count is
-- p_group_count. Group 0 of a one-table stage is the teams of group 1.
-- Empty when the group has no team or the number is out of range.
-- M46 (P3-3): a single / double elimination stage is one table of every team
-- with an entry in the stage, whatever the entry's group_no (a stage drawn from
-- grouped qualifiers keeps their group numbers on its entries).
create or replace function private.stage_group_confirmation_teams_v1(
  p_stage_id uuid,
  p_group_count integer,
  p_group_no integer
)
returns uuid[]
language sql
stable
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.stages as stage
      where stage.id = p_stage_id
        and stage.format::text in ('single_elim', 'double_elim')
    ) then (
      -- M46 (G5): elimination stage, entries only, group_no ignored.
      select coalesce(pg_catalog.array_agg(entry.team_id order by entry.team_id), array[]::uuid[])
      from public.stage_entries as entry
      where entry.stage_id = p_stage_id
        and p_group_count = 0
        and p_group_no = 0
    )
    else (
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
    )
  end
$$;

alter function private.stage_group_confirmation_teams_v1(uuid, integer, integer) owner to postgres;
revoke all on function private.stage_group_confirmation_teams_v1(uuid, integer, integer)
  from public, anon, authenticated, service_role;

-- 2. Confirm ----------------------------------------------------------------------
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
  if private.stage_group_confirmation_submitted_v1(p_stage_id) then
    return pg_catalog.jsonb_build_object('status', 'advancement_submitted');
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

-- 3. Legacy backfill -----------------------------------------------------------
-- The list of rows this migration wrote (P3-2). Never in any public output;
-- closed like the other private objects.
create table private.m46_legacy_backfill (
  stage_id  uuid not null,
  group_no  integer not null,
  primary key (stage_id, group_no)
);

alter table private.m46_legacy_backfill owner to postgres;
alter table private.m46_legacy_backfill enable row level security;
revoke all on table private.m46_legacy_backfill
  from public, anon, authenticated, service_role;

-- One marker per group of every last stage of a published tournament that is
-- over (it has event days, all before today in Asia/Taipei) and has at least
-- one scored done match. tournament_id comes from the stage row (P4).
with candidate as (
  select stage.tournament_id, stage.id as stage_id, layout.group_no
  from public.stages as stage
  join public.tournaments as tournament on tournament.id = stage.tournament_id
  cross join lateral (
    select private.stage_group_confirmation_group_count_v1(stage.format::text, stage.config) as group_count
  ) as counted
  cross join lateral (
    select candidate_group.group_no
    from pg_catalog.generate_series(
      case when counted.group_count = 0 then 0 else 1 end,
      counted.group_count
    ) as candidate_group(group_no)
  ) as layout
  where counted.group_count is not null
    and tournament.published_at is not null
    and exists (
      select 1 from public.event_days as event_day
      where event_day.tournament_id = stage.tournament_id
    )
    and not exists (
      select 1 from public.event_days as event_day
      where event_day.tournament_id = stage.tournament_id
        and event_day.day_date >= (pg_catalog.now() at time zone 'Asia/Taipei')::date
    )
    and not exists (
      select 1 from public.stages as later
      where later.division_id = stage.division_id
        and later.stage_order > stage.stage_order
    )
    and exists (
      select 1 from public.matches as match_row
      where match_row.stage_id = stage.id
        and match_row.status = 'done'
        and match_row.score_a is not null
        and match_row.score_b is not null
    )
    and pg_catalog.cardinality(
      private.stage_group_confirmation_teams_v1(stage.id, counted.group_count, layout.group_no)
    ) > 0
),
inserted as (
  insert into public.stage_group_confirmations (
    tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at
  )
  select candidate.tournament_id, candidate.stage_id, candidate.group_no, null, true, null, pg_catalog.now()
  from candidate
  on conflict (stage_id, group_no) do nothing
  returning stage_id, group_no
)
insert into private.m46_legacy_backfill (stage_id, group_no)
select inserted.stage_id, inserted.group_no from inserted;

notify pgrst, 'reload schema';

reset lock_timeout;
