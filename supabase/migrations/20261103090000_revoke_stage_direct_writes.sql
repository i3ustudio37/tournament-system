-- M29 (#269 item 1): remove direct UPDATE/DELETE on public.stages for clients.
--
-- 0002_tighten_grants.sql granted select/insert/update/delete on stages to
-- authenticated, and expand_atomic_schedule.sql added owner update/delete
-- policies. An owner could therefore bypass the revision and draw checks of
-- update_stage_v1 / move_stage_v1 / delete_stage_v1 (M28) by writing stages
-- directly, step by step.
--
-- * Every DB function that updates or deletes stages is SECURITY DEFINER
--   (replace_division_stage_plan_v1, change_stage_structure, update_stage_v1,
--   delete_stage_v1, move_stage_v1) and stages has no FORCE RLS, so they are
--   unaffected.
-- * SELECT and INSERT stay (the web app still inserts new stages).
-- * The two policies are dropped as well, so an accidental future grant is
--   still denied by RLS.
-- * FK cascades from tournaments/divisions run as RI triggers and do not check
--   the caller's DELETE privilege on stages.
--
-- Rollback: docs/rollback/revoke-stage-direct-writes-down-m29.sql. If M28 must
-- also be rolled back, run the M29 down FIRST.
revoke update, delete on table public.stages from public, anon, authenticated;

drop policy stages_owner_update on public.stages;
drop policy stages_owner_delete on public.stages;
