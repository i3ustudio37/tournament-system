begin;
select no_plan();
select ok(to_regprocedure('public.get_stage_tiebreak_editable_v1(uuid,uuid)') is not null,
  'T9 get RPC exists');

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('14609001-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

-- Each blocking condition gets its own division, with an otherwise editable stage.
-- Temporarily remove the match constraints to exercise the done/actual-start
-- predicates independently of the score/status predicates. Rollback restores them.
alter table public.matches drop constraint matches_done_has_scores, drop constraint matches_actual_started_requires_start;
set local session_replication_role = replica;
insert into auth.users(id,email) values (pg_temp.id(1),'t9-owner@example.test'), (pg_temp.id(2),'t9-other@example.test');
insert into public.tournaments(id,owner_id,name,public_slug,is_public,published_at)
values (pg_temp.id(10),pg_temp.id(1),'T9 published','t9-published',true,now()),
       (pg_temp.id(11),pg_temp.id(2),'T9 other owner','t9-other-owner',false,null);
insert into public.divisions(id,tournament_id,name,division_order)
select pg_temp.id(100+n), pg_temp.id(case when n >= 20 then 11 else 10 end), 'Division ' || n, n+1
from unnest(array[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,17,18,19,20]) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(200+n), pg_temp.id(case when n >= 20 then 11 else 10 end), pg_temp.id(100+n),
  case when n=18 then 2 else 1 end,
  'Stage ' || n, (case when n in (0,7) then 'swiss' when n=17 then 'single_elim' else 'round_robin' end)::public.stage_format,
  '{"pointsToWin":13,"time":{"mode":"ends","ends":6}}'
from unnest(array[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,17,18,19,20]) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
select pg_temp.id(300+n),pg_temp.id(10),pg_temp.id(100+n),2,'Later stage','single_elim','{}'
from generate_series(12,15) n;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
values (pg_temp.id(318),pg_temp.id(10),pg_temp.id(118),1,'Earlier stage','round_robin','{}'),
       (pg_temp.id(319),pg_temp.id(10),pg_temp.id(119),2,'Later stage','single_elim','{}');
insert into public.teams(id,tournament_id,division_id,name,team_no)
select pg_temp.id(1000+10*n+t),pg_temp.id(10),pg_temp.id(100+n),'Team ' || t,t
from unnest(array[8,10,11,12,15]) n cross join generate_series(1,3) t;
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
values (pg_temp.id(10),pg_temp.id(113),pg_temp.id(313),'later-score',1,1);
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot)
values (pg_temp.id(10),pg_temp.id(114),pg_temp.id(314),1,'{}');
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,is_current)
values (pg_temp.id(10),pg_temp.id(119),pg_temp.id(319),1,'{}',false);
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,status)
values (pg_temp.id(10),pg_temp.id(118),pg_temp.id(318),'earlier-playing',1,'playing');
insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id)
values (pg_temp.id(10),pg_temp.id(115),pg_temp.id(315),'later-pending',1,pg_temp.id(1151),null);
set local session_replication_role = origin;

create function pg_temp.rev() returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(10);
$$;

create function pg_temp.check_case(n integer, label text, blocked_code text, rule text default 'rr-v1:pr;end=lot')
returns setof text language plpgsql as $$
declare
  can_edit boolean;
  saved jsonb;
  wanted jsonb;
  revision bigint := pg_temp.rev();
begin
  select editable into strict can_edit
  from public.get_stage_tiebreak_editable_v1(pg_temp.id(10), pg_temp.id(100+n))
  where stage_id = pg_temp.id(200+n);

  saved := public.set_stage_tiebreak_rule_v1(
    pg_temp.id(10), pg_temp.id(100+n), pg_temp.id(200+n), revision, rule
  );
  wanted := case when blocked_code is null
    then jsonb_build_object('ok',true,'revision',revision+1)
    else jsonb_build_object('ok',false,'code',blocked_code)
  end;

  return next is(can_edit,(saved->>'ok')::boolean,'T9 get agrees with set / ' || label);
  return next is(saved,wanted,'T9 set outcome / ' || label);
end;
$$;

set local role anon;
select throws_ok(
  $$select * from public.get_stage_tiebreak_editable_v1(pg_temp.id(10),pg_temp.id(100))$$,
  '42501','permission denied for function get_stage_tiebreak_editable_v1','T9 anon cannot execute get');
select throws_ok(
  $$select public.set_stage_tiebreak_rule_v1(pg_temp.id(10),pg_temp.id(100),pg_temp.id(200),0,'swiss-v3:ow;end=lot')$$,
  '42501','permission denied for function set_stage_tiebreak_rule_v1','T9 anon cannot execute set');
reset role;

set local "request.jwt.claim.sub" = '14609001-0000-4000-8000-000000000002';
set local role authenticated;
select is((select count(*) from public.get_stage_tiebreak_editable_v1(pg_temp.id(10),pg_temp.id(100))),
  0::bigint,'T9 get returns no rows to a non-owner');
select is(public.set_stage_tiebreak_rule_v1(pg_temp.id(10),pg_temp.id(100),pg_temp.id(200),0,
  'swiss-v3:ow;end=lot')->>'code','not_owner','T9 set rejects the same non-owner');
reset role;

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claims" = '{}';
set local role authenticated;
select is(auth.uid(),null::uuid,'T9 authenticated fixture has no sub claim');
select is((select count(*) from public.get_stage_tiebreak_editable_v1(pg_temp.id(10),pg_temp.id(100))),
  0::bigint,'T9 get returns no rows without a sub claim');
select is(public.set_stage_tiebreak_rule_v1(pg_temp.id(10),pg_temp.id(100),pg_temp.id(200),0,
  'swiss-v3:ow;end=lot')->>'code','not_owner','T9 set rejects the same missing sub claim');
reset role;

set local "request.jwt.claim.sub" = '14609001-0000-4000-8000-000000000001';
create temporary table before_get as
select (select jsonb_object_agg(id, config) from public.stages) as configs,
       (select jsonb_object_agg(id, schedule_revision) from public.tournaments) as revisions;
set local role authenticated;
select is((select count(*) from public.get_stage_tiebreak_editable_v1(pg_temp.id(10),pg_temp.id(120))),
  0::bigint,'T9 get returns no rows for another tournament division');
select is(public.set_stage_tiebreak_rule_v1(pg_temp.id(10),pg_temp.id(120),pg_temp.id(220),pg_temp.rev(),
  'rr-v1:pr;end=lot')->>'code','wrong_division','T9 set rejects the same mismatched division');
select results_eq(
  $$select stage_id, editable from public.get_stage_tiebreak_editable_v1(pg_temp.id(10),pg_temp.id(112)) order by stage_id$$,
  $$values (pg_temp.id(212),false), (pg_temp.id(312),false)$$,
  'T9 get returns every stage of the requested division only');
reset role;
select is((select jsonb_object_agg(id, config) from public.stages),
  (select configs from before_get),'T9 get preserves stage configs');
select is((select jsonb_object_agg(id, schedule_revision) from public.tournaments),
  (select revisions from before_get),'T9 get preserves tournament revisions');

set local role authenticated;
-- Fixture 17 covers unsupported formats; the setter returns wrong_format before consulting the helper.
select * from pg_temp.check_case(17,'elimination format','wrong_format');
-- Fixtures 1–6 each isolate one predicate on a match in the selected stage.
-- Fixtures 7–11 each isolate one kind of ranking or advancement record in that stage.
-- Fixtures 12–15 each isolate one kind of record in the successor stage.
select assertion
from (values
  (1,'playing'),(2,'done'),(3,'score_a only'),(4,'score_b only'),
  (5,'end_scores only'),(6,'actual_started_at only'),
  (7,'swiss_round_snapshots'),(8,'stage_tie_resolutions'),(9,'stage_group_confirmations'),
  (10,'stage_group_manual_rankings'),(11,'stage_advancement_overrides'),
  (12,'later stage_entries'),(13,'later score'),(14,'later current draw'),
  (15,'later pending match with a team')
) as cases(n,label)
cross join lateral pg_temp.check_case(n,label,'stage_has_scores',
  case when n=7 then 'swiss-v3:ow;end=lot' else 'rr-v1:pr;end=lot' end) as assertion;

select * from pg_temp.check_case(0,'Swiss stage with no records',null,'swiss-v3:ow;end=lot');
set local private.schedule_revision_markers = '';
select * from pg_temp.check_case(18,'earlier stage already playing',null);
set local private.schedule_revision_markers = '';
select * from pg_temp.check_case(19,'later stage has only a non-current draw',null);
reset role;

select * from finish();
rollback;
