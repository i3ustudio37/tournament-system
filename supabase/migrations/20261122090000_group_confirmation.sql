-- M44 (G2): each group's ranking confirmed by the organiser.
-- Plan: docs/group-confirmation-plan.md §3.1–§3.3 and "G2 細節" (security
-- review dispositions P2-1..P2-4 and P3, legacy markers, ranking scope, the
-- TS <-> DB group_no table). Rollback: docs/rollback/group-confirmation-down-m44.sql.
--
-- The database never computes, compares or completes a ranking: the TS engine
-- does (server actions before calling the RPC, and every public read). The
-- RPCs below only check ownership, the stage, the group and the shape of the
-- submitted ranking, then store a canonical copy of it.
--
-- group_no (same table on both sides and in the tests):
--   round robin, groupCount > 1      -> 1..groupCount
--   round robin, one table           -> 0
--   Swiss                            -> 0
--   group double elimination         -> 1..groupCount (always grouped)
-- A team's group is private.advancement_override_team_group_v1 (entry, else
-- lowest match group, else 1); for a one-table stage that 1 is stored as 0.
--
-- "Submitted" is the record_tie_resolution_v1 freeze test
-- (20261011090000_swiss_tiebreak_rule.sql:313-338): a later stage of the same
-- division has entries, or a later stage's match has started.
set lock_timeout = '5s';

-- 1. Table ---------------------------------------------------------------------
create table public.stage_group_confirmations (
  tournament_id  uuid not null,
  stage_id       uuid not null,
  group_no       integer not null,
  -- Canonical [{"rank": r, "teamId": "<uuid>"}, ...] sorted by rank, teamId;
  -- null only on a legacy marker row.
  ranking        jsonb,
  legacy         boolean not null default false,
  confirmed_by   uuid,
  confirmed_at   timestamptz not null,
  primary key (stage_id, group_no),
  constraint stage_group_confirmations_stage_fk
    foreign key (stage_id, tournament_id)
    references public.stages (id, tournament_id) on delete cascade,
  constraint stage_group_confirmations_group_no_check
    check (group_no between 0 and 32),
  -- A legacy marker has no ranking and no author; a confirmation has both.
  constraint stage_group_confirmations_legacy_check
    check (
      (legacy and ranking is null and confirmed_by is null)
      or (not legacy and ranking is not null and confirmed_by is not null)
    ),
  constraint stage_group_confirmations_ranking_check
    check (
      ranking is null
      or (pg_catalog.jsonb_typeof(ranking) = 'array'
        and pg_catalog.jsonb_array_length(ranking) >= 1
        and pg_catalog.octet_length(ranking::text) <= 65536)
    )
);

create index stage_group_confirmations_tournament_idx
  on public.stage_group_confirmations (tournament_id, stage_id, group_no);

alter table public.stage_group_confirmations owner to postgres;
alter table public.stage_group_confirmations enable row level security;

-- Read only, owner only. Writes go through the SECURITY DEFINER RPCs below;
-- the public reads the rows only through get_public_board_v1 (no confirmed_by).
create policy stage_group_confirmations_owner_select
  on public.stage_group_confirmations
  for select to authenticated
  using (private.owns_tournament(tournament_id));

revoke all on table public.stage_group_confirmations
  from public, anon, authenticated, service_role;
grant select on table public.stage_group_confirmations to authenticated;

-- 2. Helpers (postgres only) ----------------------------------------------------

-- Number of confirmable groups of a stage: 0 for one table (round robin with
-- one group, Swiss), n for a grouped stage, null for any other format.
create function private.stage_group_confirmation_group_count_v1(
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
    else null
  end
$$;

alter function private.stage_group_confirmation_group_count_v1(text, jsonb) owner to postgres;
revoke all on function private.stage_group_confirmation_group_count_v1(text, jsonb)
  from public, anon, authenticated, service_role;

-- The teams of one group (sorted), for a stage whose group count is
-- p_group_count. Group 0 of a one-table stage is the teams of group 1.
-- Empty when the group has no team or the number is out of range.
create function private.stage_group_confirmation_teams_v1(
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

alter function private.stage_group_confirmation_teams_v1(uuid, integer, integer) owner to postgres;
revoke all on function private.stage_group_confirmation_teams_v1(uuid, integer, integer)
  from public, anon, authenticated, service_role;

-- The record_tie_resolution_v1 freeze test, for one stage.
create function private.stage_group_confirmation_submitted_v1(p_stage_id uuid)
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

alter function private.stage_group_confirmation_submitted_v1(uuid) owner to postgres;
revoke all on function private.stage_group_confirmation_submitted_v1(uuid)
  from public, anon, authenticated, service_role;

-- 3a. Confirm ----------------------------------------------------------------------
-- Returns {"status": "ok", "revision": n} or {"status": <failure>}.
create function public.confirm_stage_group_v1(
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
  select stage.format::text, stage.config
  into v_format, v_config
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
  if p_ranking is null
     or pg_catalog.jsonb_typeof(p_ranking) <> 'array'
     or pg_catalog.octet_length(p_ranking::text) > 65536 then
    return pg_catalog.jsonb_build_object('status', 'invalid_ranking');
  end if;

  v_count := pg_catalog.jsonb_array_length(p_ranking);
  if v_count < 1 or v_count > v_group_size
     or (v_format <> 'group_double_elim' and v_count <> v_group_size) then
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

-- 3b. Unconfirm --------------------------------------------------------------------
create function public.unconfirm_stage_group_v1(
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

  v_group_count := private.stage_group_confirmation_group_count_v1(v_format, v_config);
  if v_group_count is null then
    return pg_catalog.jsonb_build_object('status', 'invalid_format');
  end if;

  -- The number only (a stored row may outlive its group's teams).
  if p_group_no is null
     or not ((v_group_count = 0 and p_group_no = 0)
       or (v_group_count > 0 and p_group_no between 1 and v_group_count)) then
    return pg_catalog.jsonb_build_object('status', 'invalid_group');
  end if;

  if private.stage_group_confirmation_submitted_v1(p_stage_id) then
    return pg_catalog.jsonb_build_object('status', 'advancement_submitted');
  end if;

  delete from public.stage_group_confirmations as confirmation
  where confirmation.stage_id = p_stage_id
    and confirmation.group_no = p_group_no
    and confirmation.tournament_id = p_tournament_id;
  get diagnostics affected = row_count;
  if affected = 0 then
    return pg_catalog.jsonb_build_object('status', 'not_found');
  end if;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001',
      message = 'unconfirm_stage_group_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object('status', 'ok', 'revision', next_revision);
end;
$$;

alter function public.unconfirm_stage_group_v1(uuid, bigint, uuid, integer) owner to postgres;
revoke all on function public.unconfirm_stage_group_v1(uuid, bigint, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.unconfirm_stage_group_v1(uuid, bigint, uuid, integer)
  to authenticated;

-- 4. Legacy markers -------------------------------------------------------------
-- Every group of every confirmable stage whose advancement is submitted right
-- now gets one marker (legacy, no ranking, no author). The TS side counts a
-- marker as confirmed only while that stage stays submitted.
insert into public.stage_group_confirmations (
  tournament_id, stage_id, group_no, ranking, legacy, confirmed_by, confirmed_at
)
select stage.tournament_id, stage.id, layout.group_no, null, true, null, pg_catalog.now()
from public.stages as stage
cross join lateral (
  select private.stage_group_confirmation_group_count_v1(stage.format::text, stage.config) as group_count
) as counted
cross join lateral (
  select candidate.group_no
  from pg_catalog.generate_series(
    case when counted.group_count = 0 then 0 else 1 end,
    counted.group_count
  ) as candidate(group_no)
) as layout
where counted.group_count is not null
  and private.stage_group_confirmation_submitted_v1(stage.id)
  and pg_catalog.cardinality(
    private.stage_group_confirmation_teams_v1(stage.id, counted.group_count, layout.group_no)
  ) > 0;

-- 5. get_public_board_v1 -------------------------------------------------------
-- M18a (20261023090000_public_board_rpc.sql:49-238) verbatim plus one array
-- key, group_confirmations: one element per row of this tournament with
-- exactly confirmed_at, group_no, legacy, ranking, stage_id (ordered by
-- stage_id, group_no; [] when none). The board now has eleven keys.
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
-- M14 (20261021090000_advancement_overrides.sql:609-776) verbatim plus one
-- deletion (security review P2-3): the group confirmations go with the
-- entries and matches they confirmed.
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
