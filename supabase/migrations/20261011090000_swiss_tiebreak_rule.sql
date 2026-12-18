-- M9: Swiss ranking rules (#67).
--
-- Plan: docs/swiss-tiebreak-67-plan.md §4. SQL still never ranks teams; this
-- migration only lets a Swiss stage store its ranking choice in the existing
-- `tiebreakRule` key and lets its organizer record a play-off or lot.
--
--   1. private.stage_tiebreak_config_valid_v1: redefined from
--      20261009090000_stage_tiebreak_rules.sql (M7, unchanged since — checked
--      by grep at M9 time). Only the tiebreakRule part changes: round-robin
--      keeps its three rules; Swiss takes 'diff-v1' or a 'swiss-v1:' string;
--      every other format still takes none. The per-format key counts and the
--      key allow-lists already leave tiebreakRule out, so nothing else moves.
--   2. public.record_tie_resolution_v1: redefined from M7. Swiss stages are
--      accepted (scope 'group', no group number); a Swiss stage is complete
--      once every configured round is drawn and every row but a bye is done.
--      The new checks sit after the owner check, the lock, the markers and
--      the revision CAS, and before the INSERT, like every other check.
--   3. The grants of both functions are restated as in M7.
--
-- Compatible with code that predates M9: old code never writes a Swiss
-- tiebreakRule and never records a Swiss tie. Apply M9 before merging the
-- code (plan §4.3). Safe to re-run (create or replace).
-- Rollback: docs/rollback/67-down.md.
set lock_timeout = '5s';

-- 1. Ranking-key checks -------------------------------------------------------
-- p_is_last_stage null = unknown (the trigger path): the last-stage rule for
-- finalRankingRule is skipped, everything else is checked.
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

  -- #67: round-robin keeps its three named rules; Swiss takes diff-v1 or a
  -- swiss-v1 string (src/lib/engine/swiss-ranking.ts, same grammar and the
  -- same case table swiss-rule.cases.json); every other format takes none.
  if p_config ? 'tiebreakRule' then
    if pg_catalog.jsonb_typeof(p_config -> 'tiebreakRule') <> 'string' then
      return false;
    end if;
    v_rule := p_config ->> 'tiebreakRule';
    if p_format = 'round_robin' then
      if v_rule not in ('diff-v1', 'h2h-ratio-v1', 'h2h-diff-v1') then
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

revoke all on function private.stage_tiebreak_config_valid_v1(text, jsonb, boolean)
  from public, anon, authenticated, service_role;

-- 2. Record ---------------------------------------------------------------------
create or replace function public.record_tie_resolution_v1(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_stage_id uuid,
  p_scope text,
  p_group_no integer,
  p_team_ids uuid[],
  p_method text,
  p_note text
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
  v_division_id uuid;
  v_stage_order integer;
  v_format text;
  v_config jsonb;
  v_group_count integer;
  grouped boolean;
  v_team_id uuid;
  team_group integer;
  team_groups integer[] := array[]::integer[];
  v_team_set uuid[];
  v_team_ids uuid[];
  v_note text;
  other_count integer;
  saved_id uuid;
  v_round_count integer;
  v_last_round integer;
begin
  -- Do not let an unauthorised caller queue behind another tournament's lock.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_owner');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_owner');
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
  where tournament.id = p_tournament_id;

  if p_expected_revision is null
     or current_revision is null
     or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_revision');
  end if;

  -- Input shape.
  if p_scope is null or p_scope not in ('group', 'cross_group')
     or p_method is null or p_method not in ('playoff', 'lot')
     or p_team_ids is null
     or pg_catalog.array_ndims(p_team_ids) is distinct from 1
     or pg_catalog.cardinality(p_team_ids) not between 2 and 8
     or pg_catalog.array_position(p_team_ids, null) is not null
     or (select pg_catalog.count(distinct item) from pg_catalog.unnest(p_team_ids) as item)
        <> pg_catalog.cardinality(p_team_ids)
     or (p_group_no is not null and p_group_no < 1)
     or (p_scope = 'cross_group' and p_group_no is not null) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_input');
  end if;

  -- Trim every kind of blank (space, tab, newline), not only spaces.
  v_note := nullif(pg_catalog.btrim(p_note, E' \t\r\n\f\v'), '');
  if v_note is not null and pg_catalog.char_length(v_note) > 200 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'note_too_long');
  end if;

  -- The stage.
  select stage.division_id, stage.stage_order, stage.format::text, stage.config
  into v_division_id, v_stage_order, v_format, v_config
  from public.stages as stage
  where stage.id = p_stage_id
    and stage.tournament_id = p_tournament_id;

  if v_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'wrong_stage');
  end if;

  -- #67: Swiss stages take records too.
  if v_format not in ('round_robin', 'swiss') then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_round_robin');
  end if;

  -- A Swiss stage is one ungrouped table.
  if v_format = 'swiss' and (p_scope <> 'group' or p_group_no is not null) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'wrong_group');
  end if;

  v_group_count := case
    when private.stage_plan_json_integer_v1(v_config -> 'groupCount', 1, 32)
      then (v_config ->> 'groupCount')::numeric::integer
    else 1
  end;
  grouped := v_group_count > 1;

  if (p_scope = 'group' and grouped and p_group_no is null)
     or (p_scope = 'group' and not grouped and p_group_no is not null)
     or (p_scope = 'cross_group' and not grouped) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'wrong_group');
  end if;

  -- Every team is an entrant of this stage (entries, or its own matches for a
  -- stage without entries, like buildStageStandings), and in the right group.
  foreach v_team_id in array p_team_ids loop
    if not exists (
         select 1 from public.stage_entries as entry
         where entry.stage_id = p_stage_id and entry.team_id = v_team_id
       )
       and not exists (
         select 1 from public.matches as match_row
         where match_row.stage_id = p_stage_id
           and (match_row.team_a_id = v_team_id or match_row.team_b_id = v_team_id)
       ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'team_not_in_stage');
    end if;

    team_group := coalesce(
      (select entry.group_no from public.stage_entries as entry
       where entry.stage_id = p_stage_id and entry.team_id = v_team_id
         and entry.group_no is not null
       limit 1),
      (select match_row.group_no from public.matches as match_row
       where match_row.stage_id = p_stage_id
         and (match_row.team_a_id = v_team_id or match_row.team_b_id = v_team_id)
         and match_row.group_no is not null
       order by match_row.group_no
       limit 1),
      1
    );

    if p_scope = 'group' and grouped and team_group <> p_group_no then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'wrong_group');
    end if;
    if p_scope = 'cross_group' and team_group = any(team_groups) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'wrong_group');
    end if;
    team_groups := team_groups || team_group;
  end loop;

  -- #67: a Swiss stage is finished once every configured round is drawn
  -- (reserved slots, with no team on either side, do not count as drawn) and
  -- every row but a bye is done. A bye row stays pending: one side only, no
  -- court and no time, as persist_swiss_round reads it.
  if v_format = 'swiss' then
    if not private.stage_plan_json_integer_v1(v_config -> 'roundCount', 1, 32) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stage_incomplete');
    end if;
    v_round_count := (v_config ->> 'roundCount')::numeric::integer;

    select pg_catalog.max(
      (pg_catalog.regexp_match(match_row.match_key, '^swiss:r([0-9]+):m([0-9]+)$'))[1]::integer
    )
    into v_last_round
    from public.matches as match_row
    where match_row.stage_id = p_stage_id
      and match_row.match_key ~ '^swiss:r([0-9]+):m([0-9]+)$'
      and (match_row.team_a_id is not null or match_row.team_b_id is not null);

    if v_last_round is null or v_last_round < v_round_count or exists (
      select 1 from public.matches as match_row
      where match_row.stage_id = p_stage_id
        and match_row.status <> 'done'
        and not (
          (match_row.team_a_id is null) <> (match_row.team_b_id is null)
          and match_row.court_no is null
          and match_row.scheduled_at is null
        )
    ) then
      return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stage_incomplete');
    end if;

  -- The teams' groups are finished: they have matches, and every one is done.
  elsif exists (
    select 1 from public.matches as match_row
    where match_row.stage_id = p_stage_id
      and match_row.status <> 'done'
      and (not grouped or coalesce(match_row.group_no, 1) = any(team_groups))
  ) or not exists (
    select 1 from public.matches as match_row
    where match_row.stage_id = p_stage_id
      and (not grouped or coalesce(match_row.group_no, 1) = any(team_groups))
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stage_incomplete');
  end if;

  -- Frozen once advancement out of this stage was submitted (plan §4.2).
  if exists (
       select 1
       from public.stages as later
       join public.stage_entries as entry on entry.stage_id = later.id
       where later.tournament_id = p_tournament_id
         and later.division_id = v_division_id
         and later.stage_order > v_stage_order
     )
     or exists (
       select 1
       from public.stages as later
       join public.matches as match_row on match_row.stage_id = later.id
       where later.tournament_id = p_tournament_id
         and later.division_id = v_division_id
         and later.stage_order > v_stage_order
         and (match_row.status <> 'pending'
           or match_row.score_a is not null
           or match_row.score_b is not null
           or match_row.end_scores is not null
           or match_row.actual_started_at is not null)
     ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'advancement_submitted'
    );
  end if;

  v_team_set := array(select item from pg_catalog.unnest(p_team_ids) as item order by item);
  -- Store the order as an ordinary 1-based array whatever bounds came in.
  v_team_ids := array(
    select item from pg_catalog.unnest(p_team_ids) with ordinality as listed(item, position)
    order by listed.position
  );

  select pg_catalog.count(*)::integer
  into other_count
  from public.stage_tie_resolutions as resolution
  where resolution.stage_id = p_stage_id
    and not (resolution.scope = p_scope
      and resolution.group_no is not distinct from p_group_no
      and resolution.team_set = v_team_set);
  if other_count >= 256 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'too_many');
  end if;

  insert into public.stage_tie_resolutions as resolution (
    tournament_id, stage_id, group_no, scope, team_ids, team_set, method, note, created_by
  ) values (
    p_tournament_id, p_stage_id, p_group_no, p_scope, v_team_ids, v_team_set,
    p_method, v_note, (select auth.uid())
  )
  on conflict on constraint stage_tie_resolutions_set_key do update
  set team_ids = excluded.team_ids,
      method = excluded.method,
      note = excluded.note,
      created_at = pg_catalog.now(),
      created_by = excluded.created_by
  returning resolution.id into saved_id;

  next_revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if next_revision <> p_expected_revision + 1 then
    raise exception using errcode = '40001',
      message = 'record_tie_resolution_v1 revision invariant failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'version', 1, 'ok', true, 'revision', next_revision, 'id', saved_id
  );
end;
$$;

revoke all on function public.record_tie_resolution_v1(uuid, bigint, uuid, text, integer, uuid[], text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_tie_resolution_v1(uuid, bigint, uuid, text, integer, uuid[], text, text)
  to authenticated;
