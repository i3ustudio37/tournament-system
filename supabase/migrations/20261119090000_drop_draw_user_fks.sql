-- M41 (#384): draw actors follow the other plain UUID actor columns.
-- Deleting a user no longer nulls these fields. Owner deletion cascades the
-- tournament and its draws/audits; ownership transfer is not supported.
set lock_timeout = '5s';
alter table public.stage_draws drop constraint stage_draws_created_by_fkey;
alter table public.stage_draw_audits drop constraint stage_draw_audits_actor_fkey;
notify pgrst, 'reload schema';
reset lock_timeout;
