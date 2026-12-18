-- Add the optional round-robin cycle count to the public rules projection.
-- Rollback: docs/rollback/public-rules-round-robin-cycles-down.sql.
-- Apply through the transactional migration runner, or use psql -X -v ON_ERROR_STOP=1 -1.
set lock_timeout = '5s';

do $public_rules_cycle_count$
declare
  rules_function oid := pg_catalog.to_regprocedure('public.get_public_rules_v1(text)');
begin
  if (
    select pg_catalog.md5(procedure.prosrc)
    from pg_catalog.pg_proc as procedure
    where procedure.oid = rules_function
  ) is distinct from 'f0bce4cefdab4a71bf1c7ef865c7c6df' then
    raise exception using errcode = '55000', message = 'public_rules_cycle_count_precheck_failed',
      detail = 'public.get_public_rules_v1(text) does not match the expected function body.';
  end if;

  -- Preserve the rest of the definition and the existing owner and grants.
  execute pg_catalog.replace(
    pg_catalog.pg_get_functiondef(rules_function),
    $projection$                  or (entry.key = 'forfeitWinScore' and pg_catalog.jsonb_typeof(entry.value) = 'number')$projection$,
    $projection$                  or (entry.key = 'forfeitWinScore' and pg_catalog.jsonb_typeof(entry.value) = 'number')
                  or (entry.key = 'cycleCount' and stage.format = 'round_robin'
                      and entry.value in ('1'::jsonb, '2'::jsonb, '3'::jsonb, '4'::jsonb))$projection$
  );
end;
$public_rules_cycle_count$;
