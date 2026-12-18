-- Item 163 S5c: lock a stage's tiebreak rule when any of its matches has scores.
-- Down: docs/rollback/tiebreak-score-lock-down.sql
set lock_timeout = '5s';

do $tiebreak_score_lock_precheck$
begin
  if pg_catalog.to_regprocedure('private.stage_has_scores_v1(uuid)') is not null
     or pg_catalog.to_regprocedure('private.guard_stage_tiebreak_score_lock_v1()') is not null
     or exists (
       select 1 from pg_catalog.pg_trigger as trigger_row
       where trigger_row.tgrelid = 'public.stages'::regclass
         and trigger_row.tgname = 'stages_tiebreak_score_lock'
     ) then
    raise exception using errcode = '55000', message = 'tiebreak_score_lock_precheck_failed',
      detail = 'A score lock object already exists';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc as proc
    where proc.oid = pg_catalog.to_regprocedure('private.guard_published_tournament_settings()')
      and pg_catalog.md5(proc.prosrc) = 'da7c4d21cfa23f90c7c35e59bfb79e77'
      and pg_catalog.pg_get_userbyid(proc.proowner) = 'postgres'
      and proc.proacl = '{postgres=X/postgres}'::aclitem[]
  ) then
    raise exception using errcode = '55000', message = 'tiebreak_score_lock_precheck_failed',
      detail = 'private.guard_published_tournament_settings()';
  end if;
end;
$tiebreak_score_lock_precheck$;

create function private.stage_has_scores_v1(p_stage_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.matches as match
    where match.stage_id = p_stage_id
      and (
        match.status in ('playing', 'done')
        or match.score_a is not null
        or match.score_b is not null
        or match.end_scores is not null
        or match.actual_started_at is not null
      )
  );
$$;

alter function private.stage_has_scores_v1(uuid) owner to postgres;
revoke all on function private.stage_has_scores_v1(uuid) from public, anon, authenticated, service_role;

create function private.guard_stage_tiebreak_score_lock_v1()
returns trigger language plpgsql volatile security definer set search_path = ''
as $$
begin
  if new.config -> 'tiebreakRule' is not distinct from old.config -> 'tiebreakRule' then
    return new;
  end if;

  -- Use the same tournament lock as matches_schedule_revision.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(old.tournament_id::text, 684033561924879125)
  );

  if private.stage_has_scores_v1(old.id) then
    raise exception using errcode = '55000', message = 'stage_has_scores';
  end if;
  return new;
end;
$$;

alter function private.guard_stage_tiebreak_score_lock_v1() owner to postgres;
revoke all on function private.guard_stage_tiebreak_score_lock_v1() from public, anon, authenticated, service_role;

create trigger stages_tiebreak_score_lock
before update on public.stages
for each row execute function private.guard_stage_tiebreak_score_lock_v1();

notify pgrst, 'reload schema';
reset lock_timeout;
