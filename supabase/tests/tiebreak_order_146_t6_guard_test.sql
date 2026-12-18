begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('14606002-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
insert into auth.users(id,email) values (pg_temp.id(1),'t6-guard@example.test');
insert into public.tournaments(id,owner_id,name,public_slug)
values (pg_temp.id(2),pg_temp.id(1),'T6 guard','t6-guard');
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.id(10+n),pg_temp.id(2),'Division ' || n,n from generate_series(1,5) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(20+n),pg_temp.id(2),pg_temp.id(10+n),1,'Stage ' || n,format::public.stage_format,config::jsonb
from (values
  (1,'round_robin','{"pointsToWin":13,"tiebreakRule":"rr-v1:pr;end=lot"}'),
  (2,'round_robin','{"pointsToWin":13}'),
  (3,'single_elim','{"pointsToWin":13}'),
  (4,'swiss','{"pointsToWin":13,"tiebreakRule":"swiss-v2:ow;self=zero;opp=full"}'),
  (5,'round_robin','{"pointsToWin":13}')
) fixtures(n,format,config);
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,score_a)
values (pg_temp.id(2),pg_temp.id(12),pg_temp.id(22),'score',1,1);
update public.tournaments set published_at=now(),is_public=true where id=pg_temp.id(2);

select lives_ok($$update public.stages set config=jsonb_set(config,'{tiebreakRule}','"rr-v1:pd;end=lot"')
  where id=pg_temp.id(21)$$,'H2 direct rule-only update succeeds before play');
select throws_ok(format('update public.stages set config=%L where id=pg_temp.id(%s)', config, n),
  '55000','tournament_published','H2 rejects / ' || label) from (values
  (21,'other config field','{"pointsToWin":15,"tiebreakRule":"rr-v1:pr;end=lot"}'),
  (22,'scored stage','{"pointsToWin":13,"tiebreakRule":"rr-v1:pr;end=lot"}'),
  (21,'legacy rule','{"pointsToWin":13,"tiebreakRule":"diff-v1"}'),
  (21,'mismatched prefix','{"pointsToWin":13,"tiebreakRule":"swiss-v3:ow;end=lot"}'),
  (21,'JSON null','{"pointsToWin":13,"tiebreakRule":null}'),
  (21,'JSON number','{"pointsToWin":13,"tiebreakRule":1}'),
  (21,'missing key','{"pointsToWin":13}')
) fixtures(n,label,config);
select throws_ok($$update public.stages set format='swiss',
  config=jsonb_set(config,'{tiebreakRule}','"swiss-v3:ow;end=lot"') where id=pg_temp.id(21)$$,
  '55000','tournament_published','H2 rejects a format change even with a matching rule');
select throws_ok($$update public.stages set config=jsonb_set(config,'{tiebreakRule}','"rr-v1:pr.pr;end=lot"')
  where id=pg_temp.id(21)$$,'22023','invalid stage ranking rule','G-b still leaves grammar to the config guard');

create function pg_temp.owner_update(n integer, rename text, rule text default null) returns jsonb
language plpgsql volatile as $$
declare
  stage public.stages%rowtype;
  revision bigint;
begin
  -- Each pgTAP assertion represents a separate owner request.
  perform set_config('private.schedule_revision_markers','',true);
  select * into strict stage from public.stages where id=pg_temp.id(20+n);
  select schedule_revision into strict revision from public.tournaments where id=stage.tournament_id;
  return public.update_stage_v1(stage.tournament_id,stage.division_id,stage.id,revision,
    coalesce(rename,stage.name),stage.format::text,
    case when rule is null then stage.config else jsonb_set(stage.config,'{tiebreakRule}',to_jsonb(rule)) end);
end;
$$;
set local "request.jwt.claim.sub" = '14606002-0000-4000-8000-000000000001';
set local role authenticated;
select is(pg_temp.owner_update(n,'Renamed')->>'ok','true','H2 owner can rename / ' || label)
from (values (2,'scored'),(3,'elimination'),(4,'legacy Swiss'),(5,'no rule key')) fixtures(n,label);
select is(pg_temp.owner_update(1,null,'rr-v1:pr;end=lot')->>'ok','true',
  'H2 update_stage_v1 can change only the rule before scores');
select throws_ok($$select pg_temp.owner_update(2,null,'rr-v1:pr;end=lot')$$,'55000','tournament_published',
  'H2 update_stage_v1 cannot change the rule after scores');
reset role;

select * from finish();
rollback;
