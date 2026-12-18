begin;
select no_plan();
insert into auth.users(id,email) values ('00000001-0000-4000-8000-00000000fc35','m35-withdraw@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fc35','00000001-0000-4000-8000-00000000fc35','M34 fixed crossover','m35-withdraw');
insert into public.divisions(id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000010-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','A',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000011-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','B',2);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000012-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','C',3);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000013-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','D',4);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000014-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','E',5);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000015-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','F',6);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000004-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35',1,'Stage 1','round_robin','{"groupCount": 2, "advanceCount": 4, "tiebreakRule": "h2h-ratio-v1", "format": "round_robin", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000005-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35',2,'Stage 2','single_elim','{"placementScope": 2, "pairingRule": "crossover-v1", "format": "single_elim", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','00000010-0000-4000-8000-00000000fc35',1,1);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','00000011-0000-4000-8000-00000000fc35',1,2);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','00000012-0000-4000-8000-00000000fc35',1,3);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','00000013-0000-4000-8000-00000000fc35',2,4);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','00000014-0000-4000-8000-00000000fc35',2,5);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','00000015-0000-4000-8000-00000000fc35',2,6);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000020-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','rr:g1:r1:m1',1,1,'00000010-0000-4000-8000-00000000fc35','00000011-0000-4000-8000-00000000fc35',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000021-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','rr:g1:r2:m1',2,1,'00000011-0000-4000-8000-00000000fc35','00000012-0000-4000-8000-00000000fc35',13,0,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000022-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','rr:g1:r3:m1',3,1,'00000010-0000-4000-8000-00000000fc35','00000012-0000-4000-8000-00000000fc35',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000023-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','rr:g2:r1:m1',1,2,'00000013-0000-4000-8000-00000000fc35','00000014-0000-4000-8000-00000000fc35',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000024-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','rr:g2:r2:m1',2,2,'00000014-0000-4000-8000-00000000fc35','00000015-0000-4000-8000-00000000fc35',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000025-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000004-0000-4000-8000-00000000fc35','rr:g2:r3:m1',3,2,'00000013-0000-4000-8000-00000000fc35','00000015-0000-4000-8000-00000000fc35',13,7,'done',1);

insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
select '00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000005-0000-4000-8000-00000000fc35',team,seed
from (values ('00000010-0000-4000-8000-00000000fc35'::uuid,1),('00000013-0000-4000-8000-00000000fc35'::uuid,2),('00000011-0000-4000-8000-00000000fc35'::uuid,3),('00000014-0000-4000-8000-00000000fc35'::uuid,4)) t(team,seed);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no)
values
('00000030-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000005-0000-4000-8000-00000000fc35','se:r1:m1',1,'00000010-0000-4000-8000-00000000fc35','00000014-0000-4000-8000-00000000fc35','pending',1),
('00000031-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000005-0000-4000-8000-00000000fc35','se:r1:m2',1,'00000013-0000-4000-8000-00000000fc35','00000011-0000-4000-8000-00000000fc35','pending',2),
('00000032-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35','00000005-0000-4000-8000-00000000fc35','se:r2:m1',2,null,null,'pending',1);
set session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id='00000002-0000-4000-8000-00000000fc35';
set session_replication_role=origin;

select set_config('request.jwt.claim.sub','00000001-0000-4000-8000-00000000fc35',true);
select set_config('request.jwt.claims','{"sub":"00000001-0000-4000-8000-00000000fc35","role":"authenticated"}',true);
select set_config('private.schedule_revision_markers','',true);
set local session_replication_role=replica;
insert into public.courts(tournament_id,court_no,name) values ('00000002-0000-4000-8000-00000000fc35',1,'Court 1');
set local session_replication_role=origin;
-- Genuine INSERT trigger, with the already-qualified receiving stage fixture.
insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by) values
 ('00000030-0000-4000-8000-00000000fc35','00000002-0000-4000-8000-00000000fc35','00000003-0000-4000-8000-00000000fc35',1,gen_random_uuid(),'00000001-0000-4000-8000-00000000fc35');
select is((select count(*) from public.push_outbox where kind='match_called' and match_id='00000030-0000-4000-8000-00000000fc35' and sent_at is null),1::bigint,'S13 withdrawal starts with genuine pending called notification');
update public.push_outbox set claimed_at=now(),claim_token=gen_random_uuid() where kind='match_called' and match_id='00000030-0000-4000-8000-00000000fc35';
set local role authenticated;
select is(public.withdraw_advancement_v1('00000002-0000-4000-8000-00000000fc35','00000005-0000-4000-8000-00000000fc35',(select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fc35'))->>'ok','true','S13 real withdrawal succeeds');
reset role;
select ok((select sent_at is not null and last_error='cancelled' and claim_token is null from public.push_outbox where kind='match_called' and match_id='00000030-0000-4000-8000-00000000fc35'),'S13 withdrawal cancels claimed called row');
select is((select count(*) from public.match_calls where match_id='00000030-0000-4000-8000-00000000fc35'),0::bigint,'S13 clears called record');
select is((select count(*) from public.push_message_v1((select id from public.push_outbox where kind='match_called' and match_id='00000030-0000-4000-8000-00000000fc35'))),0::bigint,'withdrawn called message unavailable');
select * from finish();
rollback;
