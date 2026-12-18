begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('14606001-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

-- Each blocking condition gets its own division, with an otherwise editable stage.
-- Temporarily remove the match constraints to exercise the done/actual-start
-- predicates independently of the score/status predicates. Rollback restores them.
alter table public.matches drop constraint matches_done_has_scores, drop constraint matches_actual_started_requires_start;
set local session_replication_role = replica;
insert into auth.users(id,email) values (pg_temp.id(1),'t6-owner@example.test'), (pg_temp.id(2),'t6-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug,is_public,published_at)
values (pg_temp.id(10),pg_temp.id(1),'T6 published','t6-published',true,now()),
       (pg_temp.id(11),pg_temp.id(1),'T6 started','t6-started',false,null);
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.id(100+n), pg_temp.id(case when n >= 20 then 11 else 10 end), 'Division ' || n, n+1
from generate_series(0,21) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(200+n), pg_temp.id(case when n >= 20 then 11 else 10 end), pg_temp.id(100+n),
  case when n=18 then 2 else 1 end,
  'Stage ' || n, (case when n in (7,16) then 'swiss' when n=17 then 'single_elim' else 'round_robin' end)::public.stage_format,
  '{"pointsToWin":13,"time":{"mode":"ends","ends":6}}'
from generate_series(0,21) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(300+n),pg_temp.id(10),pg_temp.id(100+n),2,'Later stage','single_elim','{}'
from generate_series(12,15) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values (pg_temp.id(318),pg_temp.id(10),pg_temp.id(118),1,'Earlier stage','round_robin','{}'),
       (pg_temp.id(319),pg_temp.id(10),pg_temp.id(119),2,'Later stage','single_elim','{}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(1000+10*n+t),pg_temp.id(10),pg_temp.id(100+n),'Team ' || t,t
from unnest(array[8,10,11,12,15,16]) n cross join generate_series(1,3) t;
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,status,score_a,score_b,end_scores,actual_started_at)
select pg_temp.id(10),pg_temp.id(100+n),pg_temp.id(200+n),'fixture',1,
  (case n when 1 then 'playing' when 2 then 'done' else 'pending' end)::public.match_status,
  case when n=3 then 1 end, case when n=4 then 1 end, case when n=5 then '[[1,0]]'::jsonb end,
  case when n=6 then now() end
from generate_series(1,6) n;
insert into public.swiss_round_snapshots(tournament_id,division_id,stage_id,round_no,path,
  original_reservations,filled_matches,deleted_reservation_ids,pairing_inputs,tiebreak_rule)
values (pg_temp.id(10),pg_temp.id(107),pg_temp.id(207),2,'insert','[]','[]','{}','{}','swiss-v3:;end=lot');
insert into public.stage_tie_resolutions(tournament_id,stage_id,scope,team_ids,team_set,method,created_by)
values (pg_temp.id(10),pg_temp.id(208),'group',array[pg_temp.id(1081),pg_temp.id(1082)],
  array[pg_temp.id(1081),pg_temp.id(1082)],'lot',pg_temp.id(1));
insert into public.stage_group_confirmations(tournament_id,stage_id,group_no,ranking,legacy,confirmed_at)
values (pg_temp.id(10),pg_temp.id(209),1,null,true,now());
insert into public.stage_group_manual_rankings(tournament_id,stage_id,group_no,team_ids,basis,created_by,created_at)
values (pg_temp.id(10),pg_temp.id(210),1,array[pg_temp.id(1101),pg_temp.id(1102)],'[{}]',pg_temp.id(1),now());
insert into public.stage_advancement_overrides(tournament_id,stage_id,team_id,kind,replacement_team_id,created_by)
values (pg_temp.id(10),pg_temp.id(211),pg_temp.id(1111),'withdrawn',pg_temp.id(1112),pg_temp.id(1));
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id)
values (pg_temp.id(10),pg_temp.id(112),pg_temp.id(312),pg_temp.id(1121));
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,score_a)
values (pg_temp.id(10),pg_temp.id(113),pg_temp.id(313),'later-score',1,1),
       (pg_temp.id(11),pg_temp.id(121),pg_temp.id(221),'elsewhere-score',1,1);
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot)
values (pg_temp.id(10),pg_temp.id(114),pg_temp.id(314),1,'{}');
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,is_current)
values (pg_temp.id(10),pg_temp.id(119),pg_temp.id(319),1,'{}',false);
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,status)
values (pg_temp.id(10),pg_temp.id(118),pg_temp.id(318),'earlier-playing',1,'playing');
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id)
values (pg_temp.id(10),pg_temp.id(115),pg_temp.id(315),'later-pending',1,pg_temp.id(1151),null),
       (pg_temp.id(10),pg_temp.id(116),pg_temp.id(216),'sw:r1:m1',1,pg_temp.id(1161),pg_temp.id(1162)),
       (pg_temp.id(10),pg_temp.id(116),pg_temp.id(216),'sw:r1:bye',1,pg_temp.id(1163),null);
set local session_replication_role = origin;

create function pg_temp.rev(t integer default 10) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(t);
$$;
create function pg_temp.save(n integer, rule text default 'rr-v1:pr;end=lot')
returns jsonb language sql volatile as $$
  select public.set_stage_tiebreak_rule_v1(
    pg_temp.id(case when n>=20 then 11 else 10 end), pg_temp.id(100+n), pg_temp.id(200+n),
    pg_temp.rev(case when n>=20 then 11 else 10 end), rule
  );
$$;

set local role anon;
select throws_ok($$select public.set_stage_tiebreak_rule_v1(null,null,null,0,null)$$,
  '42501','permission denied for function set_stage_tiebreak_rule_v1','H1 anon has no RPC execute');
reset role;

set local "request.jwt.claim.sub" = '14606001-0000-4000-8000-000000000002';
set local role authenticated;
select is(pg_temp.save(0)->>'code','not_owner','H1 non-owner cannot write');
reset role;
set local "request.jwt.claim.sub" = '14606001-0000-4000-8000-000000000001';

create temporary table before_save as
select pg_temp.rev() as revision, to_jsonb(s) as stage from public.stages s where id = pg_temp.id(200);
grant select on before_save to authenticated;
set local role authenticated;
select is(pg_temp.save(0),jsonb_build_object('ok',true,'revision',(select revision+1 from before_save)),
  'H1 published scoreless stage is saved at revision +1');
select is((select to_jsonb(s) from public.stages s where id=pg_temp.id(200)),
  (select jsonb_set(stage,'{config,tiebreakRule}','"rr-v1:pr;end=lot"') from before_save),
  'H1 only the tiebreakRule field changed');

select is(pg_temp.save(0)->>'code','invalid_transaction_state','G-c rejects an existing revision marker');
set local private.schedule_revision_markers = '';
select is(pg_temp.save(0),jsonb_build_object('ok',true,'revision',pg_temp.rev(),'unchanged',true),
  'H1 equal rule returns unchanged');
select is(pg_temp.rev(),(select revision+1 from before_save),'H1 unchanged preserves revision');
select is(public.set_stage_tiebreak_rule_v1(pg_temp.id(10),pg_temp.id(120),pg_temp.id(200),pg_temp.rev(),
  'rr-v1:pr;end=lot')->>'code','wrong_division','H1 foreign division is rejected');
select is(public.set_stage_tiebreak_rule_v1(pg_temp.id(10),pg_temp.id(100),pg_temp.id(201),pg_temp.rev(),
  'rr-v1:pr;end=lot')->>'code','not_found','H1 stage in the wrong division is hidden');
select is(public.set_stage_tiebreak_rule_v1(pg_temp.id(10),pg_temp.id(100),pg_temp.id(200),pg_temp.rev()-1,
  'rr-v1:pr;end=lot')->>'code','stale_revision','H1 stale revision is rejected');
select is(pg_temp.save(17)->>'code','wrong_format','H1 elimination has no tiebreak order');
select is(pg_temp.save(0,rule)->>'code','invalid_rule','H1 invalid rule / ' || label) from (values
  ('legacy','diff-v1'),('other format','swiss-v3:ow;end=lot'),('grammar','rr-v1:pr.pr;end=lot'),
  ('null',null),('too long','rr-v1:' || repeat('x',64))
) cases(label,rule);

select is(pg_temp.save(n,case when n=7 then 'swiss-v3:ow;end=lot' else 'rr-v1:pr;end=lot' end)->>'code',
  'stage_has_scores','H1 blocks / ' || label) from (values
  (1,'playing'),(2,'done'),(3,'score_a only'),(4,'score_b only'),(5,'end_scores only'),(6,'actual_started_at only'),
  (7,'swiss_round_snapshots'),(8,'stage_tie_resolutions'),(9,'stage_group_confirmations'),
  (10,'stage_group_manual_rankings'),(11,'stage_advancement_overrides'),
  (12,'later entries'),(13,'later score'),(14,'later current draw'),(15,'later pending match with a team')
) cases(n,label);
select is(pg_temp.save(18)->>'ok','true','H1 same-division earlier stage already playing is editable');
set local private.schedule_revision_markers = '';
select is(pg_temp.save(19)->>'ok','true','H1 later stage with only a non-current draw is editable');
set local private.schedule_revision_markers = '';
select is(pg_temp.save(16,'swiss-v3:ow;end=lot')->>'ok','true','H1 Swiss round one with a pending bye is editable');
select is(pg_temp.save(20)->>'ok','true','H1 unpublished event with scores in another division is editable');
reset role;

set local session_replication_role = replica;
update public.tournaments set schedule_revision=9223372036854775807 where id=pg_temp.id(10);
set local session_replication_role = origin;
set local private.schedule_revision_markers = '';
set local role authenticated;
select is(pg_temp.save(0)->>'code','version_exhausted','G-c exhausted revision is rejected');
reset role;

select * from finish();
rollback;
