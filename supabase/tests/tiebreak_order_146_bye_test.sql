begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('14602000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.swiss(config jsonb default '{}') returns jsonb language sql immutable as $$
  select '{"format":"swiss","roundCount":1,"pointsToWin":13,"advanceCount":null,"time":{"mode":"open","minutes":30,"bufferMinutes":0},
    "tiebreakRule":"swiss-v3:pd;end=lot"}'::jsonb || config;
$$;
insert into auth.users(id,email) values (pg_temp.id(1),'order-bye@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values (pg_temp.id(2),pg_temp.id(1),'Order byes','order-byes-146');
insert into public.divisions(id,tournament_id,name,division_order) values (pg_temp.id(3),pg_temp.id(2),'Swiss',1);

create function pg_temp.insert_stage(cfg jsonb, fmt public.stage_format default 'swiss') returns void language sql as $$
  insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
  values (pg_temp.id(4),pg_temp.id(2),pg_temp.id(3),1,'Swiss',fmt,cfg);
$$;
create temporary table bad_bye_cases as
select * from (values
  ('legacy Swiss v2', 'swiss', pg_temp.swiss('{"tiebreakRule":"swiss-v2:pd;self=virtual;opp=full","byeWinScore":5,"byeLoseScore":4}')),
  ('round robin', 'round_robin', '{"format":"round_robin","pointsToWin":13,"groupCount":1,"time":{"mode":"open","minutes":30,"bufferMinutes":0},
    "tiebreakRule":"rr-v1:;end=playoff","byeWinScore":5,"byeLoseScore":4}'::jsonb),
  ('missing pointsToWin', 'swiss', pg_temp.swiss('{"byeLoseScore":9999}') - 'pointsToWin'),
  ('string win', 'swiss', pg_temp.swiss('{"byeWinScore":"13"}')),
  ('fractional win', 'swiss', pg_temp.swiss('{"byeWinScore":13.5}')),
  ('negative win', 'swiss', pg_temp.swiss('{"byeWinScore":-1}')),
  ('zero win', 'swiss', pg_temp.swiss('{"byeWinScore":0}')),
  ('win above target', 'swiss', pg_temp.swiss('{"byeWinScore":14}')),
  ('lose equal to target', 'swiss', pg_temp.swiss('{"byeLoseScore":13}')),
  ('lose equal to effective win', 'swiss', pg_temp.swiss('{"byeWinScore":5,"byeLoseScore":5}')),
  ('negative lose', 'swiss', pg_temp.swiss('{"byeLoseScore":-1}')),
  ('fractional lose', 'swiss', pg_temp.swiss('{"byeLoseScore":5.5}')),
  ('string lose', 'swiss', pg_temp.swiss('{"byeLoseScore":"5"}'))
) as cases(label,fmt,config);

grant select on bad_bye_cases to authenticated;
select set_config('request.jwt.claim.sub', pg_temp.id(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub',pg_temp.id(1),'role','authenticated')::text, true);
set local role authenticated;
select throws_ok(format('select pg_temp.insert_stage(%L,%L)', config, fmt),
  '22023','invalid stage ranking rule','C4+ authenticated direct INSERT / ' || label)
from bad_bye_cases;
select lives_ok($$select pg_temp.insert_stage(pg_temp.swiss('{"byeWinScore":13.0,"byeLoseScore":5}'))$$,
  'C4+ authenticated direct INSERT accepts legal integral decimal');
reset role;

create function pg_temp.update_config(fmt text, cfg jsonb) returns jsonb language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  return public.update_stage_v1(pg_temp.id(2),pg_temp.id(3),pg_temp.id(4),
    (select schedule_revision from public.tournaments where id = pg_temp.id(2)),'Swiss',fmt,cfg);
end;
$$;
set local role authenticated;
select throws_ok($$select pg_temp.update_config('round_robin',
  '{"format":"round_robin","groupCount":1,"pointsToWin":13,"time":{"mode":"open","minutes":30,"bufferMinutes":0},
    "tiebreakRule":"rr-v1:;end=playoff","byeLoseScore":5}')$$,
  '22023','invalid stage ranking rule','C4+ update RPC refuses format conversion preserving a bye key');
select throws_ok($$select pg_temp.update_config('swiss', pg_temp.swiss('{"pointsToWin":4,"byeLoseScore":5}'))$$,
  '22023','invalid stage ranking rule','C4+ update RPC refuses target reduction below bye loss');
select throws_ok($$select pg_temp.update_config('swiss', pg_temp.swiss('{"pointsToWin":4,"forfeitLoseScore":5}'))$$,
  '22023','invalid stage forfeit lose score','C4+ target reduction matches the existing forfeit validation');
reset role;

select is(private.stage_structure_change_config_valid_v1(fmt, config, true, 2), false,
  'C4 structure validation / ' || label)
from bad_bye_cases;
select ok(private.stage_structure_change_config_valid_v1('swiss',pg_temp.swiss('{"byeWinScore":5,"byeLoseScore":0}'),true,2),
  'C4 structure validator accepts both optional bye keys');

insert into public.teams(id,tournament_id,division_id,name,team_no)
values (pg_temp.id(11),pg_temp.id(2),pg_temp.id(3),'A',1),
       (pg_temp.id(12),pg_temp.id(2),pg_temp.id(3),'B',2),
       (pg_temp.id(14),pg_temp.id(2),pg_temp.id(3),'C',3);
create function pg_temp.replace_plan(cfg jsonb) returns text language plpgsql as $$
begin
  perform set_config('private.schedule_revision_markers', '', true);
  return public.replace_division_stage_plan_v1(pg_temp.id(2),pg_temp.id(3),
    (select schedule_revision from public.tournaments where id = pg_temp.id(2)),
    jsonb_build_object('version',1,'stages',jsonb_build_array(jsonb_build_object(
      'existing_stage_id',pg_temp.id(4),'name','Swiss','format',cfg->>'format','config',cfg))))->>'code';
end;
$$;
set local role authenticated;
select is(pg_temp.replace_plan(pg_temp.swiss('{"byeWinScore":13.0,"byeLoseScore":5}')),
  'applied','C4 replace-plan RPC accepts both optional bye keys');
select is(pg_temp.replace_plan(pg_temp.swiss('{"byeWinScore":5,"byeLoseScore":5}')),
  'invalid_payload','C4 replace-plan RPC rejects score at the effective win bound');
reset role;

-- A match with entered scores makes a structural change ineligible. A
-- bye-score change leaves the match and its score intact.
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
values (pg_temp.id(2),pg_temp.id(3),pg_temp.id(4),pg_temp.id(11),1),
       (pg_temp.id(2),pg_temp.id(3),pg_temp.id(4),pg_temp.id(12),2),
       (pg_temp.id(2),pg_temp.id(3),pg_temp.id(4),pg_temp.id(14),3);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,score_a,score_b,status,court_no)
values (pg_temp.id(13),pg_temp.id(2),pg_temp.id(3),pg_temp.id(4),'swiss:r1:m1',1,pg_temp.id(11),pg_temp.id(12),13,4,'done',1),
       (pg_temp.id(15),pg_temp.id(2),pg_temp.id(3),pg_temp.id(4),'swiss:r1:m2',1,pg_temp.id(14),null,null,null,'pending',null);
select is(
  (select jsonb_build_array(line->'pf',line->'pa')
   from jsonb_array_elements(private.score_stage_ranking_v1(pg_temp.id(4),null,null,null,null,null)->'ranking') as line
   where line->>'team_id' = pg_temp.id(14)::text),
  '[13,5]'::jsonb, 'C4+ stored integral decimal bye score contributes to the full stage ranking');
set local role authenticated;
select is(pg_temp.update_config('swiss',pg_temp.swiss('{"byeWinScore":5,"byeLoseScore":4}'))->>'ok',
  'true','C4 only editing bye keys is non-structural even with a scored match');
reset role;
select is((select score_a from public.matches where id = pg_temp.id(13)),13,'C4 non-structural write preserved the match');

with scored as (
  select label, expected, private.score_swiss_bye_results_v1('swiss', pg_temp.swiss(config),
      '[{"a":"A","b":null,"winner":"A","sa":0,"sb":0},{"a":null,"b":"B","winner":"B","sa":0,"sb":0}]') as results
  from (values
    ('lose override', '{"byeLoseScore":5}'::jsonb, '[13,5]'::jsonb),
    ('smaller win clamps default lose', '{"byeWinScore":5}', '[5,4]'),
    ('default', '{}', '[13,7]'),
    ('integral decimal win and target', '{"pointsToWin":13.0,"byeWinScore":13.0,"byeLoseScore":5.0}', '[13,5]'),
    ('lowest win', '{"pointsToWin":1,"byeWinScore":1}', '[1,0]')
  ) as cases(label,config,expected)
)
select is(jsonb_build_array(results#>'{0,sa}',results#>'{0,sb}'),expected,'C4 bye winner A / ' || label)
from scored
union all
select is(jsonb_build_array(results#>'{1,sb}',results#>'{1,sa}'),expected,'C4 bye winner B / ' || label)
from scored;

insert into public.tournament_rules(tournament_id) values (pg_temp.id(2));
set local session_replication_role = replica;
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.id(2);
insert into public.stages(tournament_id,division_id,stage_order,name,format,config)
values
  (pg_temp.id(2),pg_temp.id(3),2,'Legacy','swiss',pg_temp.swiss(
    '{"tiebreakRule":"swiss-v2:pd;self=virtual;opp=full","byeWinScore":5,"byeLoseScore":4}')),
  (pg_temp.id(2),pg_temp.id(3),3,'Malformed','swiss',pg_temp.swiss('{"byeWinScore":"5","byeLoseScore":null}')),
  (pg_temp.id(2),pg_temp.id(3),4,'Round robin','round_robin',
    '{"format":"round_robin","groupCount":1,"tiebreakRule":"swiss-v3:pd;end=lot","byeWinScore":5,"byeLoseScore":4}');
set local session_replication_role = origin;
update public.tournament_rules set published_at=now() where tournament_id=pg_temp.id(2);

set local role anon;
select is(public.get_public_rules_v1('order-byes-146')#>'{divisions,0,stages,0,config}',
  '{"format":"swiss","roundCount":1,"pointsToWin":13,"advanceCount":null,"time":{"mode":"open","minutes":30,"bufferMinutes":0},
    "byeWinScore":5,"byeLoseScore":4}'::jsonb, 'C4 public rules project the whitelisted fields plus two numeric bye keys');
select ok(not ((stage->'config') ?| array['byeWinScore','byeLoseScore','tiebreakRule']),
  'C4 public rules drop disallowed keys / ' || (stage->>'name'))
from jsonb_array_elements(public.get_public_rules_v1('order-byes-146')#>'{divisions,0,stages}') as stage
where (stage->>'stageOrder')::integer > 1;
reset role;

select * from finish();
rollback;
