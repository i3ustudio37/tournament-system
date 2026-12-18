begin;
select no_plan();

select is(has_function_privilege(role, fn, 'EXECUTE'), allowed, 'H3 EXECUTE / ' || label || ' / ' || role)
from (values
  ('helper','private.stage_tiebreak_editable_v1(uuid)'),
  ('RPC','public.set_stage_tiebreak_rule_v1(uuid,uuid,uuid,bigint,text)'),
  ('get','public.get_stage_tiebreak_editable_v1(uuid,uuid)')
) functions(label,fn)
cross join (values ('anon'),('authenticated'),('service_role')) roles(role)
cross join lateral (select label in ('RPC','get') and role='authenticated' as allowed) access;

select ok(proc.prosecdef and pg_get_userbyid(proc.proowner)='postgres'
  and proc.proconfig=array['search_path=""'] and proc.provolatile=expected.volatility::"char"
  and proc.proacl=expected.acl::aclitem[], 'H3 owner, search_path, volatility and exact ACL / ' || expected.label)
from (values
  ('helper','private.stage_tiebreak_editable_v1(uuid)','s','{postgres=X/postgres}'),
  ('RPC','public.set_stage_tiebreak_rule_v1(uuid,uuid,uuid,bigint,text)','v','{postgres=X/postgres,authenticated=X/postgres}'),
  ('get','public.get_stage_tiebreak_editable_v1(uuid,uuid)','s','{postgres=X/postgres,authenticated=X/postgres}')
) expected(label,fn,volatility,acl) join pg_proc proc on proc.oid=to_regprocedure(expected.fn);

select * from finish();
rollback;
