-- M14 (#168 S1): organiser advancement overrides.
-- Plan: docs/advancement-override-plan.md ("設計 → 資料（M14）", "RPC",
-- "失效紀錄規則"). Rollback: docs/rollback/advancement-override-down-m14.sql.
--
-- A recorded override removes a team from the advancement out of its stage
-- and seats a replacement in the removed team's place. The organiser always
-- records or reverts an override together with a (re)submission of the next
-- stage's roster: both RPCs below validate everything, call
-- public.apply_advancement_v1 unchanged, and only after it succeeds write the
-- override row and append an audit row. apply_advancement_v1 is the only
-- place the schedule revision is bumped.
--
-- Neither new table carries the schedule revision trigger: they are written
-- after apply_advancement_v1 has already set this transaction's revision
-- marker, and a trigger would collide with it.
set lock_timeout = '5s';

-- 1. Current state: one row per removed team. No reason here, so any reader
--    allowed by RLS may see every column it is granted.
create table public.stage_advancement_overrides (
  id                   uuid primary key default gen_random_uuid(),
  tournament_id        uuid not null,
  -- The SOURCE stage: the stage the removed team would have advanced out of.
  stage_id             uuid not null,
  team_id              uuid not null,
  kind                 text not null check (kind in ('disqualified', 'withdrawn')),
  -- S1 always seats a replacement (S2 may allow null for a bye).
  replacement_team_id  uuid not null,
  created_at           timestamptz not null default now(),
  created_by           uuid not null,
  constraint stage_advancement_overrides_stage_fk
    foreign key (stage_id, tournament_id)
    references public.stages (id, tournament_id) on delete cascade,
  constraint stage_advancement_overrides_team_fk
    foreign key (team_id, tournament_id)
    references public.teams (id, tournament_id) on delete cascade,
  -- A deleted replacement removes the override with it; the next submission
  -- falls back to the derived roster.
  constraint stage_advancement_overrides_replacement_fk
    foreign key (replacement_team_id, tournament_id)
    references public.teams (id, tournament_id) on delete cascade,
  constraint stage_advancement_overrides_team_key unique (stage_id, team_id),
  constraint stage_advancement_overrides_replacement_key
    unique (stage_id, replacement_team_id),
  constraint stage_advancement_overrides_distinct check (team_id <> replacement_team_id)
);

create index stage_advancement_overrides_tournament_idx
  on public.stage_advancement_overrides (tournament_id, stage_id);

alter table public.stage_advancement_overrides enable row level security;

-- Read only. Writes go through the SECURITY DEFINER RPCs below.
create policy stage_advancement_overrides_read on public.stage_advancement_overrides
  for select to anon, authenticated
  using (
    private.owns_tournament(tournament_id)
    or private.tournament_is_public(tournament_id)
  );

revoke all on table public.stage_advancement_overrides
  from public, anon, authenticated, service_role;
grant select on table public.stage_advancement_overrides to authenticated;
-- anon never sees who wrote the row (anon cannot read tournaments.owner_id
-- either); the public contract only carries stage, team, kind, replacement.
grant select (
  id, tournament_id, stage_id, team_id, kind, replacement_team_id, created_at
) on table public.stage_advancement_overrides to anon;

-- 2. Append-only audit: every record and revert, with the reason. Owner only.
create table public.stage_advancement_override_audits (
  id                   uuid primary key default gen_random_uuid(),
  tournament_id        uuid not null,
  -- The source stage; kept (as null) if the stage is later deleted.
  stage_id             uuid,
  team_id              uuid not null,
  action               text not null check (action in ('record', 'revert')),
  kind                 text not null check (kind in ('disqualified', 'withdrawn')),
  replacement_team_id  uuid,
  reason               text not null check (char_length(reason) between 1 and 200),
  actor                uuid not null,
  created_at           timestamptz not null default now(),
  constraint stage_advancement_override_audits_tournament_fk
    foreign key (tournament_id)
    references public.tournaments (id) on delete cascade,
  constraint stage_advancement_override_audits_stage_fk
    foreign key (stage_id, tournament_id)
    references public.stages (id, tournament_id) on delete set null (stage_id)
);

create index stage_advancement_override_audits_tournament_idx
  on public.stage_advancement_override_audits (tournament_id, stage_id, created_at desc);

alter table public.stage_advancement_override_audits enable row level security;

create policy stage_advancement_override_audits_owner_select
  on public.stage_advancement_override_audits
  for select to authenticated
  using (private.owns_tournament(tournament_id));

revoke all on table public.stage_advancement_override_audits
  from public, anon, authenticated, service_role;
grant select on table public.stage_advancement_override_audits to authenticated;

-- 3. Helpers (postgres only) ----------------------------------------------------

-- The team ids of an apply_advancement_v1 entries payload, or null when the
-- payload is not an array of objects whose team_id is a uuid string. Ids are
-- compared as uuid, so letter case cannot hide a team from the checks below.
create function private.advancement_override_entry_ids_v1(p_entries jsonb)
returns uuid[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  item jsonb;
  ids uuid[] := array[]::uuid[];
begin
  if p_entries is null
     or pg_catalog.jsonb_typeof(p_entries) <> 'array'
     or pg_catalog.jsonb_array_length(p_entries) > 20000 then
    return null;
  end if;
  for item in select value from pg_catalog.jsonb_array_elements(p_entries)
  loop
    if pg_catalog.jsonb_typeof(item) <> 'object'
       or pg_catalog.jsonb_typeof(item -> 'team_id') is distinct from 'string'
       or (item ->> 'team_id') !~*
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return null;
    end if;
    ids := pg_catalog.array_append(ids, (item ->> 'team_id')::uuid);
  end loop;
  return ids;
end;
$$;

revoke all on function private.advancement_override_entry_ids_v1(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.advancement_override_entry_ids_v1(jsonb) to postgres;

-- The team's group in a stage: its entry's group_no, else its lowest match
-- group_no, else 1; null when the team is not an entrant of the stage
-- (entries, or matches for a stage without entries). Same rule as
-- record_tie_resolution_v1 (20261009090000_stage_tiebreak_rules.sql:1214).
create function private.advancement_override_team_group_v1(
  p_stage_id uuid,
  p_team_id uuid
)
returns integer
language sql
stable
set search_path = ''
as $$
  select case
    when not exists (
           select 1 from public.stage_entries as entry
           where entry.stage_id = p_stage_id and entry.team_id = p_team_id
         )
         and not exists (
           select 1 from public.matches as match_row
           where match_row.stage_id = p_stage_id
             and (match_row.team_a_id = p_team_id or match_row.team_b_id = p_team_id)
         ) then null
    else coalesce(
      (select entry.group_no from public.stage_entries as entry
       where entry.stage_id = p_stage_id and entry.team_id = p_team_id
         and entry.group_no is not null
       limit 1),
      (select match_row.group_no from public.matches as match_row
       where match_row.stage_id = p_stage_id
         and (match_row.team_a_id = p_team_id or match_row.team_b_id = p_team_id)
         and match_row.group_no is not null
       order by match_row.group_no
       limit 1),
      1
    )
  end
$$;

revoke all on function private.advancement_override_team_group_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.advancement_override_team_group_v1(uuid, uuid) to postgres;

-- 4a. Record ---------------------------------------------------------------------
create function public.override_advancement_v1(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_target_stage_id uuid,
  p_team_id uuid,
  p_kind text,
  p_reason text,
  p_replacement_team_id uuid,
  p_entries jsonb,
  p_fills jsonb,
  p_advancement_snapshot jsonb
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
  v_division_id uuid;
  v_stage_order integer;
  v_target_config jsonb;
  v_source_stage_id uuid;
  v_source_config jsonb;
  v_reason text;
  v_team_group integer;
  v_replacement_group integer;
  v_entry_ids uuid[];
  v_removed_ids uuid[];
  v_other_count integer;
  v_result jsonb;
begin
  -- 1. Owner before lock, lock, transaction state, revision CAS.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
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

  if current_revision is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_revision');
  end if;

  -- 2. The receiving stage, and the source stage derived from it (never passed in).
  select stage.division_id, stage.stage_order, stage.config
  into v_division_id, v_stage_order, v_target_config
  from public.stages as stage
  where stage.id = p_target_stage_id
    and stage.tournament_id = p_tournament_id;

  if v_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  select stage.id, stage.config
  into v_source_stage_id, v_source_config
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = v_division_id
    and stage.stage_order = v_stage_order - 1;

  if v_source_stage_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- 3. Validate everything before any write.
  if p_team_id is null
     or p_replacement_team_id is null
     or p_team_id = p_replacement_team_id
     or p_kind is null
     or p_kind not in ('disqualified', 'withdrawn') then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Trim every kind of blank (space, tab, newline), not only spaces.
  v_reason := pg_catalog.btrim(p_reason, E' \t\r\n\f\v');
  if v_reason is null or pg_catalog.char_length(v_reason) not between 1 and 200 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Both teams are entrants of the source stage.
  v_team_group := private.advancement_override_team_group_v1(v_source_stage_id, p_team_id);
  v_replacement_group := private.advancement_override_team_group_v1(
    v_source_stage_id, p_replacement_team_id
  );
  if v_team_group is null or v_replacement_group is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Q1: a grouped source feeding a crossover or draw seat keeps the seat's
  -- group, because the seat is "group:rank" (advancement_snapshot_valid_v1).
  if private.stage_plan_json_integer_v1(v_source_config -> 'groupCount', 2, 32)
     and pg_catalog.jsonb_typeof(v_target_config -> 'pairingRule') = 'string'
     and v_target_config ->> 'pairingRule' in ('crossover-v1', 'draw-v1')
     and v_team_group <> v_replacement_group then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Timing, checked here even when the roster is unchanged: once any
  -- receiving match is scored, in play or finished, nothing is recorded.
  if exists (
    select 1
    from public.matches as target_match
    where target_match.tournament_id = p_tournament_id
      and target_match.division_id = v_division_id
      and target_match.stage_id = p_target_stage_id
      and (target_match.score_a is not null
        or target_match.score_b is not null
        or target_match.end_scores is not null
        or target_match.status in (
          'playing'::public.match_status,
          'done'::public.match_status
        ))
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'blocked_dependency'
    );
  end if;

  -- The replacement is not itself removed, and does not already fill another
  -- removed team's seat. (A removed team that is another override's
  -- replacement is a chain and is allowed.)
  if exists (
       select 1 from public.stage_advancement_overrides as override_row
       where override_row.stage_id = v_source_stage_id
         and override_row.team_id = p_replacement_team_id
     )
     or exists (
       select 1 from public.stage_advancement_overrides as override_row
       where override_row.stage_id = v_source_stage_id
         and override_row.replacement_team_id = p_replacement_team_id
         and override_row.team_id <> p_team_id
     ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select pg_catalog.count(*)::integer
  into v_other_count
  from public.stage_advancement_overrides as override_row
  where override_row.stage_id = v_source_stage_id
    and override_row.team_id <> p_team_id;
  if v_other_count >= 64 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- Roster: no removed team of this stage (this one included) and the
  -- replacement present. Whether teams advanced "naturally" is TypeScript's.
  v_entry_ids := private.advancement_override_entry_ids_v1(p_entries);
  if v_entry_ids is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  v_removed_ids := pg_catalog.array_append(
    array(
      select override_row.team_id
      from public.stage_advancement_overrides as override_row
      where override_row.stage_id = v_source_stage_id
    ),
    p_team_id
  );
  if (v_entry_ids && v_removed_ids)
     or not (p_replacement_team_id = any(v_entry_ids)) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- 4. Submit. Any failure is returned as is; nothing has been written yet.
  v_result := public.apply_advancement_v1(
    p_tournament_id, p_target_stage_id, p_expected_revision,
    p_entries, p_fills, p_advancement_snapshot
  );
  if v_result is null
     or pg_catalog.jsonb_typeof(v_result) <> 'object'
     or (v_result -> 'ok') is distinct from 'true'::jsonb then
    return v_result;
  end if;

  -- 5. Only now record the override and append the audit row.
  insert into public.stage_advancement_overrides as override_row (
    tournament_id, stage_id, team_id, kind, replacement_team_id, created_at, created_by
  ) values (
    p_tournament_id, v_source_stage_id, p_team_id, p_kind, p_replacement_team_id,
    pg_catalog.clock_timestamp(), (select auth.uid())
  )
  on conflict on constraint stage_advancement_overrides_team_key do update
  set kind = excluded.kind,
      replacement_team_id = excluded.replacement_team_id,
      created_at = excluded.created_at,
      created_by = excluded.created_by;

  insert into public.stage_advancement_override_audits (
    tournament_id, stage_id, team_id, action, kind, replacement_team_id,
    reason, actor, created_at
  ) values (
    p_tournament_id, v_source_stage_id, p_team_id, 'record', p_kind,
    p_replacement_team_id, v_reason, (select auth.uid()), pg_catalog.clock_timestamp()
  );

  return v_result;
end;
$$;

alter function public.override_advancement_v1(
  uuid, bigint, uuid, uuid, text, text, uuid, jsonb, jsonb, jsonb
) owner to postgres;
revoke all on function public.override_advancement_v1(
  uuid, bigint, uuid, uuid, text, text, uuid, jsonb, jsonb, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.override_advancement_v1(
  uuid, bigint, uuid, uuid, text, text, uuid, jsonb, jsonb, jsonb
) to authenticated;

-- 4b. Revert ---------------------------------------------------------------------
create function public.revert_advancement_override_v1(
  p_tournament_id uuid,
  p_expected_revision bigint,
  p_target_stage_id uuid,
  p_team_id uuid,
  p_reason text,
  p_entries jsonb,
  p_fills jsonb,
  p_advancement_snapshot jsonb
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
  v_division_id uuid;
  v_stage_order integer;
  v_source_stage_id uuid;
  v_reason text;
  v_override_id uuid;
  v_kind text;
  v_replacement_team_id uuid;
  v_entry_ids uuid[];
  v_other_removed_ids uuid[];
  v_result jsonb;
begin
  -- 1. Owner before lock, lock, transaction state, revision CAS.
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as tournament
    where tournament.id = p_tournament_id
      and tournament.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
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

  if current_revision is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;
  if p_expected_revision is null or p_expected_revision <> current_revision then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'stale_revision');
  end if;

  -- 2. The receiving stage, and the source stage derived from it.
  select stage.division_id, stage.stage_order
  into v_division_id, v_stage_order
  from public.stages as stage
  where stage.id = p_target_stage_id
    and stage.tournament_id = p_tournament_id;

  if v_division_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  select stage.id
  into v_source_stage_id
  from public.stages as stage
  where stage.tournament_id = p_tournament_id
    and stage.division_id = v_division_id
    and stage.stage_order = v_stage_order - 1;

  if v_source_stage_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- 3. Validate everything before any write.
  if p_team_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  v_reason := pg_catalog.btrim(p_reason, E' \t\r\n\f\v');
  if v_reason is null or pg_catalog.char_length(v_reason) not between 1 and 200 then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  select override_row.id, override_row.kind, override_row.replacement_team_id
  into v_override_id, v_kind, v_replacement_team_id
  from public.stage_advancement_overrides as override_row
  where override_row.stage_id = v_source_stage_id
    and override_row.team_id = p_team_id;

  if v_override_id is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'not_found');
  end if;

  -- Timing, checked here even when the roster is unchanged.
  if exists (
    select 1
    from public.matches as target_match
    where target_match.tournament_id = p_tournament_id
      and target_match.division_id = v_division_id
      and target_match.stage_id = p_target_stage_id
      and (target_match.score_a is not null
        or target_match.score_b is not null
        or target_match.end_scores is not null
        or target_match.status in (
          'playing'::public.match_status,
          'done'::public.match_status
        ))
  ) then
    return pg_catalog.jsonb_build_object(
      'version', 1, 'ok', false, 'code', 'blocked_dependency'
    );
  end if;

  -- Roster: no OTHER removed team of this stage. Nothing is asserted about
  -- the reverted team or its replacement (TypeScript derives that).
  v_entry_ids := private.advancement_override_entry_ids_v1(p_entries);
  if v_entry_ids is null then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  v_other_removed_ids := array(
    select override_row.team_id
    from public.stage_advancement_overrides as override_row
    where override_row.stage_id = v_source_stage_id
      and override_row.team_id <> p_team_id
  );
  if (v_entry_ids && v_other_removed_ids) then
    return pg_catalog.jsonb_build_object('version', 1, 'ok', false, 'code', 'invalid_payload');
  end if;

  -- 4. Submit. Any failure is returned as is; nothing has been written yet.
  v_result := public.apply_advancement_v1(
    p_tournament_id, p_target_stage_id, p_expected_revision,
    p_entries, p_fills, p_advancement_snapshot
  );
  if v_result is null
     or pg_catalog.jsonb_typeof(v_result) <> 'object'
     or (v_result -> 'ok') is distinct from 'true'::jsonb then
    return v_result;
  end if;

  -- 5. Only now drop the override and append the audit row.
  delete from public.stage_advancement_overrides as override_row
  where override_row.id = v_override_id;

  insert into public.stage_advancement_override_audits (
    tournament_id, stage_id, team_id, action, kind, replacement_team_id,
    reason, actor, created_at
  ) values (
    p_tournament_id, v_source_stage_id, p_team_id, 'revert', v_kind,
    v_replacement_team_id, v_reason, (select auth.uid()), pg_catalog.clock_timestamp()
  );

  return v_result;
end;
$$;

alter function public.revert_advancement_override_v1(
  uuid, bigint, uuid, uuid, text, jsonb, jsonb, jsonb
) owner to postgres;
revoke all on function public.revert_advancement_override_v1(
  uuid, bigint, uuid, uuid, text, jsonb, jsonb, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.revert_advancement_override_v1(
  uuid, bigint, uuid, uuid, text, jsonb, jsonb, jsonb
) to authenticated;

-- 5. cancel_tournament ------------------------------------------------------------
-- M13 (20261015090000_push_notifications.sql:414) verbatim plus one deletion:
-- the current overrides go with the entries they shaped. Audits are kept.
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

reset lock_timeout;
