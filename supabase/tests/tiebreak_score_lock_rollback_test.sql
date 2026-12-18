-- <runner> \
--   <(node scripts/pgtap-wrap-script.mjs score_lock_down docs/rollback/tiebreak-score-lock-down.sql) \
--   <(node scripts/pgtap-wrap-script.mjs score_lock_up supabase/migrations/20261218090000_tiebreak_score_lock.sql) \
--   supabase/tests/tiebreak_score_lock_rollback_test.sql
begin;
select no_plan();

create function pg_temp.run_score_lock_script(script_name text) returns void language plpgsql as $$
declare script text;
begin
  select body into strict script from pgtap_scripts where name=script_name;
  execute script;
end;
$$;

create function pg_temp.run_after_ddl(ddl text, script_name text) returns void language plpgsql as $$
begin
  execute ddl;
  perform pg_temp.run_score_lock_script(script_name);
end;
$$;

create function pg_temp.run_after_body_drift(signature regprocedure, script_name text)
returns void language plpgsql as $$
declare source text;
begin
  select prosrc into strict source from pg_proc where oid=signature;
  perform pg_temp.run_after_ddl(replace(pg_get_functiondef(signature),source,source || chr(10)), script_name);
end;
$$;

select throws_ok($$select pg_temp.run_score_lock_script('score_lock_up')$$,
  '55000','tiebreak_score_lock_precheck_failed','up refuses an already installed score lock');
select throws_ok(format('select pg_temp.run_after_body_drift(%L,%L)',signature,'score_lock_down'),
  '55000','tiebreak_score_lock_rollback_precheck_failed','down refuses body drift in ' || signature)
from (values ('private.stage_has_scores_v1(uuid)'), ('private.guard_stage_tiebreak_score_lock_v1()')) funcs(signature);
select throws_ok($$select pg_temp.run_after_ddl(
    'grant execute on function private.stage_has_scores_v1(uuid) to service_role','score_lock_down')$$,
  '55000','tiebreak_score_lock_rollback_precheck_failed','down refuses changed function ACL');
select throws_ok($$select pg_temp.run_after_ddl(
  $ddl$drop trigger stages_tiebreak_score_lock on public.stages;
       create trigger stages_tiebreak_score_lock after update on public.stages for each row
       execute function private.guard_stage_tiebreak_score_lock_v1()$ddl$,'score_lock_down')$$,
  '55000','tiebreak_score_lock_rollback_precheck_failed','down refuses changed trigger type');
select throws_ok($$select pg_temp.run_after_ddl(
  $ddl$drop trigger stages_tiebreak_score_lock on public.stages;
       create trigger stages_tiebreak_score_lock before update on public.stages for each row
       execute function private.guard_published_tournament_settings()$ddl$,'score_lock_down')$$,
  '55000','tiebreak_score_lock_rollback_precheck_failed','down refuses changed trigger function');

select throws_ok(format('select pg_temp.run_after_ddl(%L,%L)', ddl, 'score_lock_down'),
  '55000','tiebreak_score_lock_rollback_precheck_failed','down refuses ' || ddl)
from (values
  ('alter function private.stage_has_scores_v1(uuid) security invoker'),
  ('alter function private.stage_has_scores_v1(uuid) reset search_path'),
  ('alter function private.stage_has_scores_v1(uuid) volatile')
) changes(ddl);

select lives_ok($$select pg_temp.run_score_lock_script('score_lock_down')$$,'down succeeds on the installed score lock');
select ok(not exists (select 1 from supabase_migrations.schema_migrations where version='20261218090000'),
  'down removes the S5c migration version');
select ok(to_regprocedure('private.stage_has_scores_v1(uuid)') is null,'down removes score helper');
select ok(to_regprocedure('private.guard_stage_tiebreak_score_lock_v1()') is null,'down removes trigger function');
select ok(not exists (select 1 from pg_trigger where tgrelid='public.stages'::regclass
    and tgname='stages_tiebreak_score_lock'),
  'down removes the trigger from stages');
select is((select md5(prosrc) from pg_proc where oid=to_regprocedure('private.guard_published_tournament_settings()')),
  'da7c4d21cfa23f90c7c35e59bfb79e77','down preserves the published guard');

select throws_ok($$select pg_temp.run_after_body_drift('private.guard_published_tournament_settings()','score_lock_up')$$,
  '55000','tiebreak_score_lock_precheck_failed','up refuses drift in the published guard');
select throws_ok($$select pg_temp.run_after_ddl(
    'grant execute on function private.guard_published_tournament_settings() to service_role','score_lock_up')$$,
  '55000','tiebreak_score_lock_precheck_failed','up refuses a changed published guard ACL');
select throws_ok($$select pg_temp.run_after_ddl(
  $ddl$grant create on schema private to service_role;
       alter function private.guard_published_tournament_settings() owner to service_role$ddl$,'score_lock_up')$$,
  '55000','tiebreak_score_lock_precheck_failed','up refuses the published guard under a different owner');

select lives_ok($$select pg_temp.run_score_lock_script('score_lock_up')$$,'up succeeds after clean down');
select is((select md5(prosrc) from pg_proc where oid=to_regprocedure(expected.signature)),expected.source_md5,
  'up restores expected source for ' || expected.signature)
from (values
  ('private.stage_has_scores_v1(uuid)', '8b03a328bfa9aa07d5ee54b780fb6b7d'),
  ('private.guard_stage_tiebreak_score_lock_v1()', 'df2f14071dec97b515ff4a5eaf45bf6d'),
  ('private.guard_published_tournament_settings()', 'da7c4d21cfa23f90c7c35e59bfb79e77')
) expected(signature,source_md5);
select ok(exists (select 1 from pg_trigger where tgrelid='public.stages'::regclass
    and tgname='stages_tiebreak_score_lock' and tgenabled='O' and tgtype=19
    and tgfoid=to_regprocedure('private.guard_stage_tiebreak_score_lock_v1()')),
  'up restores the enabled row-level BEFORE UPDATE trigger');

select * from finish();
rollback;
