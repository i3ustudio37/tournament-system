-- M18a (#181, slice S1): read one public tournament's board by its exact code.
-- Plan: docs/public-board-181-plan.md §3 S1 (dispositions R3, R4, R5 in §11).
-- Rollback: docs/rollback/public-board-rpc-down-m18a.sql.
--
-- The public page and the App API (`src/lib/public/read.ts`) read every child
-- table of `/p/<code>` through this function instead of selecting the tables
-- as anon. That is what lets M18c later revoke anon's (and authenticated's
-- public-policy) reads of the child tables: today anyone holding the public
-- key can `GET /rest/v1/teams?select=*` and read every public tournament's
-- rows at once, including the tournaments left out of the directory.
--
-- Additive only: no table, grant, policy or publication changes, so the
-- current website (which still selects the tables) keeps working while this
-- is applied.
--
-- Shape of the function, on purpose (the same guard as M16a,
-- 20261022090000_public_tournament_rpc.sql):
--   * exactly one scalar text argument: one code per call, no patterns;
--   * a code that cannot be a code (null, > 64 chars, anything outside
--     [a-z0-9-]) returns null before any table is read;
--   * the same predicate as the public page: `public_slug = p_slug and
--     is_public`; a miss of any kind is the same null, so the caller cannot
--     tell "no such code" from "not public";
--   * one SELECT, so every array comes from one snapshot.
--
-- Output: one jsonb object with exactly these ten keys, each an array (`[]`,
-- never null, when there are no rows):
--   teams, stages, stage_entries, matches, divisions, event_days, courts,
--   tie_resolutions, advancement_overrides, award_settings.
-- Each element carries exactly the columns the public read already selects
-- (the website's column lists, cited per array below) and nothing else: never
-- matches.end_scores, stage_tie_resolutions.note/created_by,
-- stage_advancement_overrides.created_by, tournaments.owner_id, nor any
-- tournament_id. `division_courts` and `division_days` are not top-level keys:
-- they are nested in each `divisions` element, in the PostgREST embedded shape
-- that `DivisionRow` (src/lib/divisions/repository.ts) reads (plan R3).
--
-- Order: every array is totally ordered, with the same ORDER BY as the
-- website's table readers (plan R5). The trailing keys are unique per
-- tournament by these constraints: teams (division_id, team_no), stages
-- (division_id, stage_order), stage_entries (stage_id, team_id), divisions
-- (tournament_id, division_order), event_days (tournament_id, day_order),
-- courts (tournament_id, court_no), stage_advancement_overrides
-- (stage_id, team_id), division_award_settings primary key (division_id);
-- matches and stage_tie_resolutions end on their primary key `id`. The nested
-- division arrays need no order: `divisionFromRow` sorts them itself.
--
-- Safe to re-run: create or replace; the revoke/grant pair is idempotent.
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
