begin;
select no_plan();

with expected(signature, definer, volatility, acl) as (values
  ('private.stage_tiebreak_config_valid_v1(text,jsonb,boolean)', false, 'i', '{postgres=X/postgres}'),
  ('private.score_rank_block_auto_v1(uuid,integer,uuid[],jsonb,text,integer,boolean)', true, 'v', '{postgres=X/postgres}'),
  ('private.score_swiss_bye_results_v1(text,jsonb,jsonb)', false, 'i', '{postgres=X/postgres}'),
  ('private.score_qualifiers_v1(uuid,jsonb)', true, 'v', '{postgres=X/postgres}'),
  ('private.stage_structure_change_config_valid_v1(text,jsonb,boolean,bigint)', false, 'i', '{postgres=X/postgres}'),
  ('public.replace_division_stage_plan_v1(uuid,uuid,bigint,jsonb)', true, 'v', '{postgres=X/postgres,authenticated=X/postgres}'),
  ('public.get_public_rules_v1(text)', true, 's', '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres}'),
  ('private.tiebreak_order_codes_v1(text)', false, 'i', '{postgres=X/postgres}'),
  ('private.score_swiss_fieldmin_values_v1(uuid,jsonb)', false, 's', '{postgres=X/postgres}'),
  ('private.score_rank_block_order_v1(uuid,integer,uuid[],jsonb,text[],integer,boolean,jsonb)', false, 's', '{postgres=X/postgres}')
)
select is(
  jsonb_build_array(proc.prosecdef, proc.provolatile::text, proc.proconfig, pg_get_userbyid(proc.proowner), proc.proacl::text),
  jsonb_build_array(expected.definer, expected.volatility, array['search_path=""'], 'postgres', expected.acl),
  'C9 catalog / ' || expected.signature)
from expected left join pg_proc proc on proc.oid = to_regprocedure(expected.signature);

select is(has_function_privilege(role, sig, 'execute'), false, 'C9 no EXECUTE for ' || role || ' / ' || sig)
from unnest(array['anon','authenticated','service_role']) as role
cross join unnest(array[
  'private.tiebreak_order_codes_v1(text)',
  'private.score_swiss_fieldmin_values_v1(uuid,jsonb)',
  'private.score_rank_block_order_v1(uuid,integer,uuid[],jsonb,text[],integer,boolean,jsonb)'
]) as sig;

select * from finish();
rollback;
