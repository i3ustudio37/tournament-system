begin;
select plan(11);

insert into auth.users (id, email)
values ('15700000-0000-4000-8000-000000000001', 'rules-cycles@example.test');

insert into public.tournaments (id, owner_id, name, public_slug)
values ('15700000-0000-4000-8000-000000000002', '15700000-0000-4000-8000-000000000001',
        'Rules cycles', 'rules-cycles');

insert into public.divisions (id, tournament_id, name, division_order)
values ('15700000-0000-4000-8000-000000000003', '15700000-0000-4000-8000-000000000002',
        'U13組', 1);

insert into public.tournament_rules (tournament_id)
values ('15700000-0000-4000-8000-000000000002');

-- Include malformed historical values to check the public read boundary.
set local session_replication_role = replica;
insert into public.stages (tournament_id, division_id, stage_order, name, format, config)
select '15700000-0000-4000-8000-000000000002', '15700000-0000-4000-8000-000000000003',
       stage_order, label, format::public.stage_format,
       pg_catalog.jsonb_build_object('format', format, 'pointsToWin', 13, 'forfeitWinScore', 7,
         'time', '{"mode":"open","bufferMinutes":10}'::jsonb) || extra
from (values
  (1, 'Missing', 'round_robin', '{}'::jsonb),
  (2, 'Single', 'round_robin', '{"cycleCount":1}'::jsonb),
  (3, 'Double', 'round_robin', '{"cycleCount":2}'::jsonb),
  (4, 'Triple', 'round_robin', '{"cycleCount":3}'::jsonb),
  (5, 'Quadruple', 'round_robin', '{"cycleCount":4}'::jsonb),
  (6, 'String', 'round_robin', '{"cycleCount":"2"}'::jsonb),
  (7, 'Fraction', 'round_robin', '{"cycleCount":2.5}'::jsonb),
  (8, 'Out of range', 'round_robin', '{"cycleCount":5}'::jsonb),
  (9, 'Elimination', 'single_elim', '{"cycleCount":2}'::jsonb)
) as fixtures(stage_order, label, format, extra);
set local session_replication_role = origin;

set local role anon;
select is(public.get_public_rules_v1('rules-cycles'), null::jsonb, 'unpublished rules remain private');
reset role;

update public.tournament_rules set published_at = now()
where tournament_id = '15700000-0000-4000-8000-000000000002';

set local role anon;
select is(
  stage -> 'config' -> 'cycleCount',
  case when (stage ->> 'stageOrder')::int between 2 and 5
       then pg_catalog.to_jsonb((stage ->> 'stageOrder')::int - 1) end,
  (stage ->> 'name') || ' exposes only an allowed round-robin cycle count'
)
from pg_catalog.jsonb_array_elements(
  public.get_public_rules_v1('rules-cycles') #> '{divisions,0,stages}'
) as stages(stage)
order by (stage ->> 'stageOrder')::int;

select is(
  public.get_public_rules_v1('rules-cycles') #> '{divisions,0,stages,2,config,forfeitWinScore}',
  '7'::jsonb,
  'existing forfeit win score stays public'
);

select * from finish();
rollback;
