begin;
select plan(11);

insert into auth.users (id, email)
values ('e8f80000-0000-4000-8000-000000000001', 's8-owner@example.test');

insert into public.tournaments (id, owner_id, name, public_slug)
values ('e8f80000-0000-4000-8000-000000000002', 'e8f80000-0000-4000-8000-000000000001',
        'S8 Public Rules', 's8-public-rules');

insert into public.divisions (id, tournament_id, name, division_order)
values ('e8f80000-0000-4000-8000-000000000003', 'e8f80000-0000-4000-8000-000000000002',
        '公開組', 1);

insert into public.tournament_rules (tournament_id)
values ('e8f80000-0000-4000-8000-000000000002');

-- Insert malformed historical configs directly to test the read boundary.
set local session_replication_role = replica;
insert into public.stages (tournament_id, division_id, stage_order, name, format, config)
select 'e8f80000-0000-4000-8000-000000000002', 'e8f80000-0000-4000-8000-000000000003',
       stage_order, label, 'round_robin',
       '{"format":"round_robin","pointsToWin":13,"groupCount":2,"roundCount":1,"advanceCount":null,
         "grandFinal":"none","tiebreakRule":"h2h-ratio-v1","placementRule":"standard","sameUnit":"avoid",
         "garbage":{"nested":1},"time":{"mode":"open","bufferMinutes":10,"garbage":{"nested":2}}}'::jsonb
       || extra
from (values
  (1, 'Absent', '{}'::jsonb),
  (2, 'Numeric', '{"forfeitWinScore":7}'::jsonb),
  (3, 'String', '{"forfeitWinScore":"7"}'::jsonb),
  (4, 'Null', '{"forfeitWinScore":null}'::jsonb),
  (5, 'Boolean', '{"forfeitWinScore":true}'::jsonb),
  (6, 'Object', '{"forfeitWinScore":{"nested":7}}'::jsonb),
  (7, 'Array', '{"forfeitWinScore":[7]}'::jsonb)
) as fixtures(stage_order, label, extra);
set local session_replication_role = origin;

update public.tournament_rules set published_at = now()
where tournament_id = 'e8f80000-0000-4000-8000-000000000002';

-- Assertions.
set local role anon;
select is(
  public.get_public_rules_v1('s8-public-rules') #> '{divisions,0,stages,1,config,forfeitWinScore}',
  '7'::jsonb,
  'anon receives the configured numeric forfeit win score'
);
select is(
  public.get_public_rules_v1('s8-public-rules') #> '{divisions,0,stages,1,config}',
  '{"format":"round_robin","pointsToWin":13,"groupCount":2,"roundCount":1,"advanceCount":null,
    "grandFinal":"none","time":{"mode":"open","bufferMinutes":10},"forfeitWinScore":7}'::jsonb,
  'numeric config contains exactly the original whitelist plus forfeitWinScore'
);
select is(
  stage -> 'config' ? 'forfeitWinScore',
  false,
  (stage ->> 'name') || ' config does not expose forfeitWinScore'
)
from pg_catalog.jsonb_array_elements(
  public.get_public_rules_v1('s8-public-rules') #> '{divisions,0,stages}'
) as stages(stage)
where (stage ->> 'stageOrder')::integer <> 2
order by (stage ->> 'stageOrder')::integer;
reset role;

select is(
  (select array_agg(role.rolname::text order by role.rolname)
   from pg_catalog.pg_roles as role
   where role.rolname in ('anon', 'authenticated', 'service_role')
     and pg_catalog.has_function_privilege(role.oid, 'public.get_public_rules_v1(text)', 'EXECUTE')),
  array['anon', 'authenticated'],
  'effective RPC execution privileges remain limited to anon and authenticated among API roles'
);

update public.tournament_rules
set sections = '{"version":1,"sections":[{"key":"competition","hidden":true,"body":""}]}'
where tournament_id = 'e8f80000-0000-4000-8000-000000000002';

set local role anon;
select is(
  public.get_public_rules_v1('s8-public-rules') #> '{divisions,0}',
  '{"order":1,"name":"公開組","teamCap":null,"playFormat":null,"playFormatCustom":null,
    "targetDistanceMin":null,"targetDistanceMax":null,"days":[]}'::jsonb,
  'anon receives no stages or forfeit score when competition is hidden'
);
reset role;

update public.tournament_rules
set published_at = null
where tournament_id = 'e8f80000-0000-4000-8000-000000000002';

set local role anon;
select is(
  public.get_public_rules_v1('s8-public-rules'),
  null::jsonb,
  'anon receives no rules when the rules are unpublished'
);
reset role;

select * from finish();
rollback;
