-- Item 146 T6: allow a stage's tiebreak rule to change before play affects its ranking.
-- Down: docs/rollback/tiebreak-order-146-t6-down.sql
set lock_timeout = '5s';

do $tiebreak_order_146_t6_precheck_failed$
declare
  mismatched text;
begin
  if not exists (
    select 1
    from pg_catalog.pg_proc as proc
    where proc.oid = pg_catalog.to_regprocedure('private.guard_published_tournament_settings()')
      and pg_catalog.md5(proc.prosrc) = '120b0f376a4a6567b23ffe44fe145515'
      and pg_catalog.pg_get_userbyid(proc.proowner) = 'postgres'
      and proc.proacl = '{postgres=X/postgres}'::aclitem[]
  ) then
    raise exception using errcode = '55000', message = 'tiebreak_order_146_t6_precheck_failed',
      detail = 'private.guard_published_tournament_settings()';
  end if;

  select pg_catalog.string_agg(signature, ', ' order by signature) into mismatched
  from (values
    ('private.tiebreak_order_codes_v1(text)'),
    ('private.score_swiss_fieldmin_values_v1(uuid,jsonb)'),
    ('private.score_rank_block_order_v1(uuid,integer,uuid[],jsonb,text[],integer,boolean,jsonb)'),
    ('private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)'),
    ('private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean)'),
    ('private.score_swiss_bye_results_v1(text,jsonb,jsonb)'),
    ('private.score_qualifiers_v1(uuid,jsonb)'),
    ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)'),
    ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)'),
    ('public.get_public_rules_v1(text)')
  ) as expected(signature)
  where pg_catalog.to_regprocedure(signature) is null;
  if mismatched is not null then
    raise exception using errcode = '55000', message = 'tiebreak_order_146_t6_precheck_failed', detail = mismatched;
  end if;
end;
$tiebreak_order_146_t6_precheck_failed$;

create function private.stage_tiebreak_editable_v1(p_stage_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.stages as stage
    where stage.id = p_stage_id
      and stage.format in ('round_robin', 'swiss')
      and not exists (
        select 1 from public.matches as match
        where match.stage_id = stage.id
          and (match.status in ('playing', 'done')
            or match.score_a is not null or match.score_b is not null
            or match.end_scores is not null or match.actual_started_at is not null)
      )
      and not exists (select 1 from public.swiss_round_snapshots where stage_id = stage.id)
      and not exists (select 1 from public.stage_tie_resolutions where stage_id = stage.id)
      and not exists (select 1 from public.stage_group_confirmations where stage_id = stage.id)
      and not exists (select 1 from public.stage_group_manual_rankings where stage_id = stage.id)
      and not exists (select 1 from public.stage_advancement_overrides where stage_id = stage.id)
      and not exists (
        select 1 from public.stages as later
        where later.division_id = stage.division_id and later.stage_order > stage.stage_order
          and (
            exists (select 1 from public.stage_entries where stage_id = later.id)
            or exists (select 1 from public.stage_draws where stage_id = later.id and is_current)
            or exists (
              select 1 from public.matches as match
              where match.stage_id = later.id
                and (match.status in ('playing', 'done')
                  or match.score_a is not null or match.score_b is not null
                  or match.end_scores is not null or match.actual_started_at is not null
                  or (match.status = 'pending'
                    and (match.team_a_id is not null or match.team_b_id is not null)))
            )
          )
      )
  );
$$;

alter function private.stage_tiebreak_editable_v1(uuid) owner to postgres;
revoke all on function private.stage_tiebreak_editable_v1(uuid) from public, anon, authenticated, service_role;

create or replace function private.guard_published_tournament_settings()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  published boolean;
  lock_tournament_id uuid;
begin
  if tg_op = 'INSERT' then
    -- Serialize configuration writes with publish/cancel RPCs. The decision
    -- below still depends only on persisted tournament state, never the caller.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(new.tournament_id::text, 684033561924879125::bigint)
    );

    select tournament.published_at is not null
    into published
    from public.tournaments as tournament
    where tournament.id = new.tournament_id;

    if coalesce(published, false) then
      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(old.tournament_id::text, 684033561924879125::bigint)
    );

    select tournament.published_at is not null
    into published
    from public.tournaments as tournament
    where tournament.id = old.tournament_id;

    if coalesce(published, false) then
      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    -- A row can only move between tournaments through privileged SQL, but keep
    -- the lock order stable even for that path to avoid cross-tournament
    -- deadlocks. This is the same advisory key used by lock_owned_tournament.
    for lock_tournament_id in
      select distinct target.tournament_id
      from pg_catalog.unnest(array[old.tournament_id, new.tournament_id]) as target(tournament_id)
      where target.tournament_id is not null
      order by target.tournament_id
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(lock_tournament_id::text, 684033561924879125::bigint)
      );
    end loop;

    select coalesce(pg_catalog.bool_or(tournament.published_at is not null), false)
    into published
    from public.tournaments as tournament
    where tournament.id in (old.tournament_id, new.tournament_id);

    if published then
      if tg_table_name = 'courts'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then
        return new;
      elsif tg_table_name = 'divisions'
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'team_cap', 'play_format', 'play_format_custom',
          'target_distance_min', 'target_distance_max'
        ]) then
        return new;
      elsif tg_table_name = 'teams'
        and (pg_catalog.to_jsonb(new) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ])
          is not distinct from (pg_catalog.to_jsonb(old) - array[
          'name', 'org', 'leader', 'manager', 'coach',
          'member_1', 'member_2', 'member_3', 'member_4'
        ]) then
        return new;
      elsif tg_table_name = 'stages'
        and (pg_catalog.to_jsonb(new) - 'name')
          is not distinct from (pg_catalog.to_jsonb(old) - 'name') then
        return new;
      elsif tg_table_name = 'stages' then
        -- Only the stages record has a config field.
        if (
          new.config is distinct from old.config
          and (pg_catalog.to_jsonb(new) - array['name', 'config'])
            is not distinct from (pg_catalog.to_jsonb(old) - array['name', 'config'])
          and (new.config - 'tiebreakRule') is not distinct from (old.config - 'tiebreakRule')
          and pg_catalog.jsonb_typeof(new.config -> 'tiebreakRule') = 'string'
          and case new.format
            when 'round_robin' then new.config ->> 'tiebreakRule' like 'rr-v1:%'
            when 'swiss' then new.config ->> 'tiebreakRule' like 'swiss-v3:%'
            else false
          end
          and private.stage_tiebreak_editable_v1(old.id)
        ) is true then
          return new;
        end if;
      end if;

      raise exception using errcode = '55000', message = 'tournament_published';
    end if;
    return new;
  end if;

  raise exception using errcode = '55000', message = 'tournament_published';
end;
$$;

create function public.set_stage_tiebreak_rule_v1(
  p_tournament_id uuid, p_division_id uuid, p_stage_id uuid,
  p_expected_revision bigint, p_rule text
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  locked_revision bigint;
  revision bigint;
  marker text;
  stage_format text;
  stage_config jsonb;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.tournaments as t where t.id = p_tournament_id and t.owner_id = (select auth.uid())
  ) then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_owner');
  end if;
  if p_rule is null or pg_catalog.char_length(p_rule) not between 1 and 64 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_rule');
  end if;
  if not private.lock_owned_tournament(p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_owner');
  end if;

  marker := pg_catalog.current_setting('private.schedule_revision_markers',true);
  if pg_catalog.strpos(',' || coalesce(marker,'') || ',', ',' || p_tournament_id::text || ',') <> 0 then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_transaction_state');
  end if;
  select t.schedule_revision into locked_revision
  from public.tournaments as t where t.id = p_tournament_id and t.owner_id = (select auth.uid());
  if p_expected_revision is null or p_expected_revision is distinct from locked_revision then
    return pg_catalog.jsonb_build_object('ok',false,'code','stale_revision');
  end if;
  if locked_revision >= 9223372036854775807 then
    return pg_catalog.jsonb_build_object('ok',false,'code','version_exhausted');
  end if;

  if not exists (select 1 from public.divisions as d where d.id = p_division_id and d.tournament_id = p_tournament_id) then
    return pg_catalog.jsonb_build_object('ok',false,'code','wrong_division');
  end if;
  select s.format::text, s.config into stage_format, stage_config
  from public.stages as s
  where s.id = p_stage_id and s.tournament_id = p_tournament_id and s.division_id = p_division_id
  for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok',false,'code','not_found');
  end if;
  if stage_format not in ('round_robin', 'swiss') then
    return pg_catalog.jsonb_build_object('ok',false,'code','wrong_format');
  end if;
  if not (case stage_format when 'round_robin' then p_rule like 'rr-v1:%' else p_rule like 'swiss-v3:%' end) then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_rule');
  end if;
  -- This statement takes its snapshot after the tournament lock has been acquired.
  if private.stage_tiebreak_editable_v1(p_stage_id) is not true then
    return pg_catalog.jsonb_build_object('ok',false,'code','stage_has_scores');
  end if;
  if stage_config ->> 'tiebreakRule' = p_rule then
    return pg_catalog.jsonb_build_object('ok',true,'revision',locked_revision,'unchanged',true);
  end if;

  stage_config := pg_catalog.jsonb_set(stage_config, '{tiebreakRule}', pg_catalog.to_jsonb(p_rule));
  if private.stage_tiebreak_config_valid_v1(stage_format, stage_config, null) is not true then
    return pg_catalog.jsonb_build_object('ok',false,'code','invalid_rule');
  end if;
  update public.stages set config = pg_catalog.jsonb_set(config, '{tiebreakRule}', pg_catalog.to_jsonb(p_rule))
  where id = p_stage_id;
  revision := private.ensure_schedule_revision_bumped(p_tournament_id);
  if revision is distinct from locked_revision + 1 then
    raise exception using errcode = '40001', message = 'set_stage_tiebreak_rule_v1 revision invariant failed';
  end if;
  return pg_catalog.jsonb_build_object('ok',true,'revision',revision);
end;
$$;

alter function public.set_stage_tiebreak_rule_v1(uuid,uuid,uuid,bigint,text) owner to postgres;
revoke all on function public.set_stage_tiebreak_rule_v1(uuid,uuid,uuid,bigint,text) from public, anon, authenticated, service_role;
grant execute on function public.set_stage_tiebreak_rule_v1(uuid,uuid,uuid,bigint,text) to authenticated;

create function public.get_stage_tiebreak_editable_v1(p_tournament_id uuid, p_division_id uuid)
returns table(stage_id uuid, editable boolean)
language sql stable security definer set search_path = ''
as $$
  select stage.id, private.stage_tiebreak_editable_v1(stage.id)
  from public.stages as stage
  where (select auth.uid()) is not null
    and exists (
      select 1 from public.tournaments as t
      where t.id = p_tournament_id and t.owner_id = (select auth.uid())
    )
    and stage.tournament_id = p_tournament_id
    and stage.division_id = p_division_id;
$$;

alter function public.get_stage_tiebreak_editable_v1(uuid,uuid) owner to postgres;
revoke all on function public.get_stage_tiebreak_editable_v1(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_stage_tiebreak_editable_v1(uuid,uuid) to authenticated;

notify pgrst, 'reload schema';
reset lock_timeout;
