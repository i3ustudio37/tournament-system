-- M34 contract. Run with pgtap prelude via scripts/pgtap-rollback-run.sh.
begin;
select no_plan();
create function pg_temp.begin_request(p_user_id uuid)
returns void language plpgsql as $$
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
    'sub', p_user_id::text, 'role', 'authenticated')::text, true);
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;

create function pg_temp.score_payload(p_match_id uuid, p_a integer, p_b integer, p_status text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'version', 1,
    'target', pg_catalog.jsonb_build_object(
      'expected', pg_catalog.jsonb_build_object(
        'id', match.id, 'tournament_id', match.tournament_id,
        'division_id', match.division_id, 'stage_id', match.stage_id,
        'match_key', match.match_key, 'team_a_id', match.team_a_id,
        'team_b_id', match.team_b_id, 'score_a', match.score_a,
        'score_b', match.score_b, 'end_scores', match.end_scores,
        'status', match.status, 'actual_started_at', match.actual_started_at),
      'next', pg_catalog.jsonb_build_object(
        'score_a', p_a, 'score_b', p_b, 'end_scores', null,
        'status', p_status)))
  from public.matches as match where match.id = p_match_id;
$$;
revoke execute on function pg_temp.score_payload(uuid,integer,integer,text) from public;
grant execute on function pg_temp.score_payload(uuid,integer,integer,text) to authenticated;

-- Two round-robin groups of three; four qualifiers, fixed crossover without a draw.
insert into auth.users(id,email) values ('00000001-0000-4000-8000-00000000fb34','m34@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fb34','00000001-0000-4000-8000-00000000fb34','M34 fixed crossover','m34-fixed');
insert into public.divisions(id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000010-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','A',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000011-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','B',2);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000012-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','C',3);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000013-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','D',4);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000014-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','E',5);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000015-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','F',6);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000004-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34',1,'Stage 1','round_robin','{"groupCount": 2, "advanceCount": 4, "tiebreakRule": "h2h-ratio-v1", "format": "round_robin", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000005-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34',2,'Stage 2','single_elim','{"placementScope": 2, "pairingRule": "crossover-v1", "format": "single_elim", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','00000010-0000-4000-8000-00000000fb34',1,1);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','00000011-0000-4000-8000-00000000fb34',1,2);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','00000012-0000-4000-8000-00000000fb34',1,3);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','00000013-0000-4000-8000-00000000fb34',2,4);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','00000014-0000-4000-8000-00000000fb34',2,5);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','00000015-0000-4000-8000-00000000fb34',2,6);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000020-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','rr:g1:r1:m1',1,1,'00000010-0000-4000-8000-00000000fb34','00000011-0000-4000-8000-00000000fb34',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000021-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','rr:g1:r2:m1',2,1,'00000011-0000-4000-8000-00000000fb34','00000012-0000-4000-8000-00000000fb34',13,0,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000022-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','rr:g1:r3:m1',3,1,'00000010-0000-4000-8000-00000000fb34','00000012-0000-4000-8000-00000000fb34',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000023-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','rr:g2:r1:m1',1,2,'00000013-0000-4000-8000-00000000fb34','00000014-0000-4000-8000-00000000fb34',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000024-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','rr:g2:r2:m1',2,2,'00000014-0000-4000-8000-00000000fb34','00000015-0000-4000-8000-00000000fb34',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000025-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000004-0000-4000-8000-00000000fb34','rr:g2:r3:m1',3,2,'00000013-0000-4000-8000-00000000fb34','00000015-0000-4000-8000-00000000fb34',13,7,'done',1);

insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage)
select '00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34',team,seed
from (values ('00000010-0000-4000-8000-00000000fb34'::uuid,1),('00000013-0000-4000-8000-00000000fb34'::uuid,2),('00000011-0000-4000-8000-00000000fb34'::uuid,3),('00000014-0000-4000-8000-00000000fb34'::uuid,4)) t(team,seed);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no)
values
('00000030-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34','se:r1:m1',1,'00000010-0000-4000-8000-00000000fb34','00000014-0000-4000-8000-00000000fb34','pending',1),
('00000031-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34','se:r1:m2',1,'00000013-0000-4000-8000-00000000fb34','00000011-0000-4000-8000-00000000fb34','pending',2),
('00000032-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34','se:r2:m1',2,null,null,'pending',1);
set session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id='00000002-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
-- Restore fixture rows without rolling back pgTAP's assertion bookkeeping.
create temporary table original_matches as select * from public.matches where tournament_id='00000002-0000-4000-8000-00000000fb34';
create temporary table original_entries as select * from public.stage_entries where tournament_id='00000002-0000-4000-8000-00000000fb34';
create temporary table original_draws as select * from public.stage_draws where tournament_id='00000002-0000-4000-8000-00000000fb34';
create function pg_temp.restore_fixture() returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 delete from public.stage_draw_audits where tournament_id='00000002-0000-4000-8000-00000000fb34';
 delete from public.stage_draws where tournament_id='00000002-0000-4000-8000-00000000fb34';
 delete from public.stage_advancement_override_audits where tournament_id='00000002-0000-4000-8000-00000000fb34';
 delete from public.stage_advancement_overrides where tournament_id='00000002-0000-4000-8000-00000000fb34';
 delete from public.matches where tournament_id='00000002-0000-4000-8000-00000000fb34';
 delete from public.stage_entries where tournament_id='00000002-0000-4000-8000-00000000fb34';
 insert into public.matches select * from original_matches;
 insert into public.stage_entries select * from original_entries;
 insert into public.stage_draws select * from original_draws;
 set local session_replication_role=origin;
end; $$;

create function pg_temp.revision() returns bigint language sql stable as $$
 select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fb34'; $$;
create function pg_temp.draw() returns jsonb language sql stable as $$
 select snapshot from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fb34' and is_current; $$;
-- Convert a JSON RPC refusal into a pgTAP-observable exception. The RPC itself
-- returns JSON; this adapter must not be mistaken for a native SQL exception.
create function pg_temp.require_ok(result jsonb) returns void language plpgsql as $$
begin
 raise notice 'RPC outcome: %',result;
 if result->'ok' is distinct from 'true'::jsonb then
  raise exception using errcode='P0001',message=coalesce(result->>'code','null_result');
 end if;
end; $$;
create function pg_temp.correct(a integer,b integer) returns jsonb language plpgsql as $$
declare result jsonb;
begin
 perform pg_temp.begin_request('00000001-0000-4000-8000-00000000fb34');
 result:=public.correct_match_score_v2('00000002-0000-4000-8000-00000000fb34',pg_temp.score_payload('00000022-0000-4000-8000-00000000fb34',a,b,'done'));
 raise notice 'correct_match_score_v2: %',result;
 return result;
end; $$;

-- Second division of the same tournament: its receiving stage must be untouched.
set session_replication_role=replica;
insert into auth.users(id,email) values ('00000001-0000-4000-8000-00000000fb35','m34-other@example.test');
insert into public.divisions(id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fb35','00000002-0000-4000-8000-00000000fb34','Second',2);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000040-0000-4000-8000-00000000fb35','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','J',10),('00000041-0000-4000-8000-00000000fb35','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','K',11);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 ('00000004-0000-4000-8000-00000000fb35','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35',1,'D2 Stage 1','round_robin','{"groupCount": 1, "advanceCount": 2, "tiebreakRule": "h2h-ratio-v1", "format": "round_robin", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}'),
 ('00000005-0000-4000-8000-00000000fb35','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35',2,'D2 Stage 2','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values
 ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','00000004-0000-4000-8000-00000000fb35','00000040-0000-4000-8000-00000000fb35',1,1),('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','00000004-0000-4000-8000-00000000fb35','00000041-0000-4000-8000-00000000fb35',1,2),
 ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','00000005-0000-4000-8000-00000000fb35','00000040-0000-4000-8000-00000000fb35',null,1),('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','00000005-0000-4000-8000-00000000fb35','00000041-0000-4000-8000-00000000fb35',null,2);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values
 ('00000050-0000-4000-8000-00000000fb35','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','00000004-0000-4000-8000-00000000fb35','rr:g1:r1:m1',1,1,'00000040-0000-4000-8000-00000000fb35','00000041-0000-4000-8000-00000000fb35',13,7,'done',2);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values
 ('00000051-0000-4000-8000-00000000fb35','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','00000005-0000-4000-8000-00000000fb35','se:r1:m1',1,'00000040-0000-4000-8000-00000000fb35','00000041-0000-4000-8000-00000000fb35','pending',2);
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by) values
 ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb35','00000005-0000-4000-8000-00000000fb35',1,'{"version": 1, "kind": "advancement"}','00000001-0000-4000-8000-00000000fb34');
-- A foreign tournament owned by another user.
insert into public.tournaments(id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fb36','00000001-0000-4000-8000-00000000fb35','M34 foreign','m34-foreign');
insert into public.divisions(id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fb36','00000002-0000-4000-8000-00000000fb36','Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000005-0000-4000-8000-00000000fb36','00000002-0000-4000-8000-00000000fb36','00000003-0000-4000-8000-00000000fb36',2,'Foreign','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
set session_replication_role=origin;
-- restore_fixture() rebuilds the whole tournament from these copies.
insert into original_matches select * from public.matches where division_id='00000003-0000-4000-8000-00000000fb35';
insert into original_entries select * from public.stage_entries where division_id='00000003-0000-4000-8000-00000000fb35';
insert into original_draws select * from public.stage_draws where division_id='00000003-0000-4000-8000-00000000fb35';
create temporary table div2_before as select
 (select jsonb_agg(jsonb_build_array(stage_id,team_id,seed_in_stage) order by stage_id,team_id) from public.stage_entries where division_id='00000003-0000-4000-8000-00000000fb35') entries,
 (select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,status,score_a,score_b) order by id) from public.matches where division_id='00000003-0000-4000-8000-00000000fb35') matches,
 (select jsonb_agg(jsonb_build_array(stage_id,version,is_current,snapshot) order by stage_id,version) from public.stage_draws where division_id='00000003-0000-4000-8000-00000000fb35') draws;
create function pg_temp.div2_state() returns jsonb language sql stable as $$ select jsonb_build_array(
 (select jsonb_agg(jsonb_build_array(stage_id,team_id,seed_in_stage) order by stage_id,team_id) from public.stage_entries where division_id='00000003-0000-4000-8000-00000000fb35'),
 (select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,status,score_a,score_b) order by id) from public.matches where division_id='00000003-0000-4000-8000-00000000fb35'),
 (select jsonb_agg(jsonb_build_array(stage_id,version,is_current,snapshot) order by stage_id,version) from public.stage_draws where division_id='00000003-0000-4000-8000-00000000fb35')); $$;
create function pg_temp.wd(p_stage uuid,p_rev bigint,p_user uuid default '00000001-0000-4000-8000-00000000fb34',p_tid uuid default '00000002-0000-4000-8000-00000000fb34') returns jsonb language plpgsql as $$
declare result jsonb;
begin
 perform pg_temp.begin_request(p_user);
 result:=public.withdraw_advancement_v1(p_tid,p_stage,p_rev);
 raise notice 'withdraw_advancement_v1: %',result;
 return result;
end; $$;
-- Same call without resetting the per-transaction revision markers.
create function pg_temp.wd_again(p_rev bigint) returns jsonb language sql as $$
 select public.withdraw_advancement_v1('00000002-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34',p_rev); $$;
create function pg_temp.original_payload() returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'entries',(select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage) order by seed_in_stage) from pg_temp.original_entries where stage_id='00000005-0000-4000-8000-00000000fb34'),
  'fills',(select jsonb_agg(jsonb_build_object('match_id',id,'team_a_id',team_a_id,'team_b_id',team_b_id) order by id) from pg_temp.original_matches where stage_id='00000005-0000-4000-8000-00000000fb34'),
  'snapshot',(select snapshot from pg_temp.original_draws where stage_id='00000005-0000-4000-8000-00000000fb34')); $$;
revoke execute on function pg_temp.original_payload() from public;
grant execute on function pg_temp.original_payload() to authenticated;
create function pg_temp.apply_original() returns jsonb language plpgsql as $$
declare payload jsonb := pg_temp.original_payload(); result jsonb;
begin
 perform pg_temp.begin_request('00000001-0000-4000-8000-00000000fb34');
 result:=public.apply_advancement_v1('00000002-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),payload->'entries',payload->'fills',null);
 raise notice 'apply_advancement_v1: %',result;
 return result;
end; $$;
create function pg_temp.s1_state() returns jsonb language sql stable as $$ select jsonb_build_array(
 (select jsonb_agg(jsonb_build_array(team_id,group_no,seed_in_stage) order by seed_in_stage) from public.stage_entries where stage_id='00000004-0000-4000-8000-00000000fb34'),
 (select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,score_a,score_b,status) order by id) from public.matches where stage_id='00000004-0000-4000-8000-00000000fb34')); $$;
create function pg_temp.cand01_state() returns jsonb language sql stable as $$
 select jsonb_build_object(
  'matches',(select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,score_a,score_b,status) order by id) from public.matches where tournament_id='00000002-0000-4000-8000-00000000fb34'),
  'entries',(select jsonb_agg(jsonb_build_array(stage_id,team_id,group_no,seed_in_stage) order by stage_id,team_id) from public.stage_entries where tournament_id='00000002-0000-4000-8000-00000000fb34'),
  'draws',(select jsonb_agg(jsonb_build_array(stage_id,version,is_current) order by stage_id,version) from public.stage_draws where tournament_id='00000002-0000-4000-8000-00000000fb34'),
  'audits',(select count(*) from public.stage_draw_audits where tournament_id='00000002-0000-4000-8000-00000000fb34'),
  'revision',pg_temp.revision()); $$;
create temporary table s1_before as select pg_temp.s1_state() as state;

-- Full-row snapshots include every affected table and every tournament, not only counts.
create function pg_temp.full_state() returns jsonb language plpgsql as $$
declare result jsonb := '{}'; tab text; rows jsonb;
begin
 foreach tab in array array['tournaments','divisions','stages','teams','matches','stage_entries','stage_draws','stage_draw_audits','stage_advancement_overrides','stage_advancement_override_audits','stage_tie_resolutions','push_outbox','match_calls'] loop
  execute format('select coalesce(jsonb_agg(r order by r::text),''[]''::jsonb) from (select to_jsonb(t) r from public.%I t) q',tab) into rows;
  result := result || jsonb_build_object(tab,rows);
 end loop;
 return result;
end; $$;
create function pg_temp.reject(stage uuid,rev bigint,expected text,label text,usr uuid default '00000001-0000-4000-8000-00000000fb34') returns setof text language plpgsql as $$
declare before_state jsonb; result jsonb;
begin
 before_state:=pg_temp.full_state();
 execute 'set local role authenticated';
 result:=pg_temp.wd(stage,rev,usr);
 execute 'reset role';
 return next is(result->>'code',expected,label || ' code');
 return next is(pg_temp.full_state(),before_state,label || ' full state unchanged');
end; $$;
create function pg_temp.success(label text) returns setof text language plpgsql as $$
declare before_state jsonb; rev bigint; result jsonb; expected jsonb;
begin
 before_state:=pg_temp.full_state(); rev:=pg_temp.revision();
 execute 'set local role authenticated';
 result:=pg_temp.wd('00000005-0000-4000-8000-00000000fb34',rev);
 execute 'reset role';
 return next is(result,jsonb_build_object('version',1,'ok',true,'revision',rev+1),label || ' succeeds revision +1');
 return next is((select count(*) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fb34'),0::bigint,label || ' entries cleared');
 return next is((select count(*) from public.matches where stage_id='00000005-0000-4000-8000-00000000fb34' and (team_a_id is not null or team_b_id is not null)),0::bigint,label || ' seats cleared');
 -- Compare every target match column except seats (including row count, times and courts).
 return next is((select jsonb_agg(to_jsonb(m)-'team_a_id'-'team_b_id' order by id) from public.matches m where stage_id='00000005-0000-4000-8000-00000000fb34'),
 (select jsonb_agg(r-'team_a_id'-'team_b_id' order by r->>'id') from jsonb_array_elements(before_state->'matches') r where r->>'stage_id'='00000005-0000-4000-8000-00000000fb34'),label || ' match rows times courts unchanged');
 -- All non-target matches and entries are byte-for-byte unchanged (source, other division/tournament).
 return next is((select jsonb_agg(r order by r::text) from jsonb_array_elements(pg_temp.full_state()->'matches') r where r->>'stage_id'<>'00000005-0000-4000-8000-00000000fb34'),
 (select jsonb_agg(r order by r::text) from jsonb_array_elements(before_state->'matches') r where r->>'stage_id'<>'00000005-0000-4000-8000-00000000fb34'),label || ' source and other matches unchanged');
 return next is((select jsonb_agg(r order by r::text) from jsonb_array_elements(pg_temp.full_state()->'stage_entries') r where r->>'stage_id'<>'00000005-0000-4000-8000-00000000fb34'),
 (select jsonb_agg(r order by r::text) from jsonb_array_elements(before_state->'stage_entries') r where r->>'stage_id'<>'00000005-0000-4000-8000-00000000fb34'),label || ' other entries unchanged');
 foreach expected in array array[jsonb_build_object('key','stage_draws'),jsonb_build_object('key','stage_draw_audits'),jsonb_build_object('key','stage_advancement_overrides'),jsonb_build_object('key','stage_advancement_override_audits'),jsonb_build_object('key','stage_tie_resolutions'),jsonb_build_object('key','push_outbox')] loop
  return next is(pg_temp.full_state()->(expected->>'key'),before_state->(expected->>'key'),label || ' preserves ' || (expected->>'key'));
 end loop;
end; $$;

select ok((select proowner::regrole::text='postgres' from pg_proc where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure),'M30 owner unchanged');
select ok((select prosecdef from pg_proc where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure),'M30 security definer unchanged');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure),'M30 search path unchanged');
select ok(not has_function_privilege('anon','public.withdraw_advancement_v1(uuid,uuid,bigint)','execute'),'M30 anon ACL unchanged');
select ok(has_function_privilege('authenticated','public.withdraw_advancement_v1(uuid,uuid,bigint)','execute'),'M30 authenticated ACL unchanged');
select ok(not has_function_privilege('service_role','public.withdraw_advancement_v1(uuid,uuid,bigint)','execute'),'M30 service_role ACL unchanged');
select ok(not exists(select 1 from pg_proc,aclexplode(proacl) a where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure and a.grantee=0),'PUBLIC cannot execute');
create temporary table anon_before as select pg_temp.full_state() state;
set local role anon;
select throws_ok($q$select public.withdraw_advancement_v1('00000002-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34',1)$q$,'42501',null,'anon call denied');
reset role;
select is(pg_temp.full_state(),(select state from anon_before),'anon full state unchanged');
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_found','non-owner','00000001-0000-4000-8000-00000000fb35');
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb36',pg_temp.revision(),'not_found','foreign stage');
select * from pg_temp.reject(null,pg_temp.revision(),'not_found','null stage');
select * from pg_temp.reject('00000099-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_found','unknown stage');
select * from pg_temp.reject('00000004-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_submitted','first stage');
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',null,'stale_revision','null revision');
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision()-1,'stale_revision','older revision');
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision()+1,'stale_revision','future revision');
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',9223372036854775807,'stale_revision','ceiling revision');
set session_replication_role=replica;
update public.stages set format='round_robin' where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_submitted','unsupported round_robin');
set session_replication_role=replica;
update public.stages set format='swiss' where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_submitted','unsupported swiss');
set session_replication_role=replica;
update public.stages set format='group_double_elim' where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_submitted','unsupported group_double_elim');
set session_replication_role=replica;
update public.stages set format='single_elim' where id='00000005-0000-4000-8000-00000000fb34'; delete from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_submitted','not sent');
select pg_temp.restore_fixture();
set session_replication_role=replica;
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34',1,'{"version":1,"kind":"groups"}','00000001-0000-4000-8000-00000000fb34');
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'not_submitted','current non advancement draw with entries');
select pg_temp.restore_fixture();
set session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) select '00000006-0000-4000-8000-00000000fb34',tournament_id,division_id,3,'Final',format,config from public.stages where id='00000005-0000-4000-8000-00000000fb34';
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,status) values ('00000060-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000006-0000-4000-8000-00000000fb34','se:r1:m1',1,'00000010-0000-4000-8000-00000000fb34','pending');
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set status='playing' where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','target status');
set session_replication_role=replica;
update public.matches set status='pending' where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set score_a=1 where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','target score_a');
set session_replication_role=replica;
update public.matches set score_a=null where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set score_b=1 where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','target score_b');
set session_replication_role=replica;
update public.matches set score_b=null where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set end_scores='[]'::jsonb where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','target end_scores');
set session_replication_role=replica;
update public.matches set end_scores=null where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set status='playing',actual_started_at=now() where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','target actual_started_at');
set session_replication_role=replica;
update public.matches set status='pending',actual_started_at=null where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set status='playing' where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','later status');
set session_replication_role=replica;
update public.matches set status='pending' where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set score_a=1 where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','later score_a');
set session_replication_role=replica;
update public.matches set score_a=null where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set score_b=1 where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','later score_b');
set session_replication_role=replica;
update public.matches set score_b=null where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set end_scores='[]'::jsonb where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','later end_scores');
set session_replication_role=replica;
update public.matches set end_scores=null where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
update public.matches set status='playing',actual_started_at=now() where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','later actual_started_at');
set session_replication_role=replica;
update public.matches set status='pending',actual_started_at=null where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
set session_replication_role=replica;
delete from public.matches where id='00000060-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
insert into public.push_outbox(kind,tournament_id,match_id) values ('match_started','00000002-0000-4000-8000-00000000fb34','00000020-0000-4000-8000-00000000fb34');
select is(pg_temp.apply_original()->>'ok','true','crossover initial submit succeeds');
select * from pg_temp.success('crossover single elimination');
create temporary table second_before as select pg_temp.full_state() state;
set local role authenticated;
select is(pg_temp.wd_again(pg_temp.revision())->>'code','invalid_transaction_state','no draw second call same transaction');
reset role;
select is(pg_temp.full_state(),(select state from second_before),'second call full state unchanged');
select is(pg_temp.apply_original()->>'ok','true','resubmit succeeds');
select is((select jsonb_agg(jsonb_build_array(team_id,seed_in_stage) order by seed_in_stage) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fb34'),(select jsonb_agg(jsonb_build_array(team_id,seed_in_stage) order by seed_in_stage) from original_entries where stage_id='00000005-0000-4000-8000-00000000fb34'),'resubmitted entries identical');
select pg_temp.restore_fixture();
set session_replication_role=replica;
update public.stages set format='double_elim',config=(config-'pairingRule'-'byeRule') || jsonb_build_object('format','double_elim') || jsonb_build_object('pairingRule','crossover-v1') where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select is(pg_temp.apply_original()->>'ok','true','double elimination crossover submit succeeds');
select * from pg_temp.success('double_elim crossover-v1 entries without draw');
select pg_temp.restore_fixture();
set session_replication_role=replica;
update public.stages set format='single_elim',config=(config-'pairingRule'-'byeRule') || jsonb_build_object('format','single_elim') || jsonb_build_object('pairingRule','avoid-v1') where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select is(pg_temp.apply_original()->>'ok','true','legacy avoid submit succeeds');
select * from pg_temp.success('single_elim avoid-v1 entries without draw');
select pg_temp.restore_fixture();
set session_replication_role=replica;
update public.stages set format='single_elim',config=(config-'pairingRule'-'byeRule') || jsonb_build_object('format','single_elim') where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select is(pg_temp.apply_original()->>'ok','true','legacy unspecified submit succeeds');
select * from pg_temp.success('single_elim unspecified entries without draw');
select pg_temp.restore_fixture();
set session_replication_role=replica;
update public.stages set format='single_elim',config=(config-'pairingRule'-'byeRule') || jsonb_build_object('format','single_elim') || jsonb_build_object('pairingRule','draw-v1') where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.success('single_elim draw-v1 entries without draw');
select pg_temp.restore_fixture();
set session_replication_role=replica;
update public.stages set format='single_elim',config=config || '{"format":"single_elim","pairingRule":"avoid-v1"}'::jsonb where id='00000005-0000-4000-8000-00000000fb34'; update public.matches set team_b_id=null where id='00000030-0000-4000-8000-00000000fb34'; update public.matches set team_a_id='00000010-0000-4000-8000-00000000fb34' where id='00000032-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.success('pending bye including round 2');
select pg_temp.restore_fixture();
set session_replication_role=replica;
update public.matches set team_b_id=null,status='playing' where id='00000030-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
select * from pg_temp.reject('00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),'already_started','non pending bye follows M30 predicate');
select pg_temp.restore_fixture();
set session_replication_role=replica;
insert into public.match_calls(match_id,tournament_id,division_id,court_no,batch_id,called_by) values ('00000030-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34',1,gen_random_uuid(),'00000001-0000-4000-8000-00000000fb34');
set session_replication_role=origin;
select * from pg_temp.success('called match');
select is((select count(*) from public.match_calls where tournament_id='00000002-0000-4000-8000-00000000fb34'),0::bigint,'match call cleared by real trigger');
select pg_temp.restore_fixture();
set session_replication_role=replica;
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,seed_in_stage) values ('00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000006-0000-4000-8000-00000000fb34','00000010-0000-4000-8000-00000000fb34',1); insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,status) values ('00000060-0000-4000-8000-00000000fb34','00000002-0000-4000-8000-00000000fb34','00000003-0000-4000-8000-00000000fb34','00000006-0000-4000-8000-00000000fb34','se:r1:m1',1,'00000010-0000-4000-8000-00000000fb34','pending');
set session_replication_role=origin;
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fb34',pg_temp.revision())->>'ok','true','three stage withdraw succeeds');
select is((select count(*) from public.stage_entries where stage_id='00000006-0000-4000-8000-00000000fb34'),0::bigint,'later entries cleared');
select is((select count(*) from public.matches where stage_id='00000006-0000-4000-8000-00000000fb34' and (team_a_id is not null or team_b_id is not null)),0::bigint,'later seats cleared');
select pg_temp.restore_fixture();
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fb34',pg_temp.revision())->>'ok','true','withdraw before tie');
select is(pg_temp.correct(7,13)->>'code','applied','form source tie after withdraw');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fb34');
set local role authenticated;
select is(public.record_tie_resolution_v1('00000002-0000-4000-8000-00000000fb34',pg_temp.revision(),'00000004-0000-4000-8000-00000000fb34','group',1,array['00000010-0000-4000-8000-00000000fb34','00000011-0000-4000-8000-00000000fb34','00000012-0000-4000-8000-00000000fb34']::uuid[],'lot','M34 test')->>'ok','true','tie resolution can be recorded after withdrawal');
reset role;
select is(pg_temp.apply_original()->>'ok','true','resubmit after tie');
select * from pg_temp.success('nonempty tie resolutions');

-- Disqualification/replacement goes through the real override RPC; restore source scores first.
select pg_temp.restore_fixture();
set session_replication_role=replica;
delete from public.stage_tie_resolutions where tournament_id='00000002-0000-4000-8000-00000000fb34';
update public.stages set format='single_elim',config=config || '{"format":"single_elim","pairingRule":"crossover-v1"}'::jsonb where id='00000005-0000-4000-8000-00000000fb34';
set session_replication_role=origin;
create function pg_temp.override_payload() returns jsonb language sql stable as $$
 select replace(pg_temp.original_payload()::text,'00000014-0000-4000-8000-00000000fb34','00000015-0000-4000-8000-00000000fb34')::jsonb; $$;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fb34');
set local role authenticated;
select is(public.override_advancement_v1('00000002-0000-4000-8000-00000000fb34',pg_temp.revision(),'00000005-0000-4000-8000-00000000fb34','00000014-0000-4000-8000-00000000fb34','disqualified','M34 test','00000015-0000-4000-8000-00000000fb34',pg_temp.override_payload()->'entries',pg_temp.override_payload()->'fills',null)->>'ok','true','disqualification and replacement submitted');
reset role;
select * from pg_temp.success('disqualified with replacement');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fb34');
set local role authenticated;
select is(public.apply_advancement_v1('00000002-0000-4000-8000-00000000fb34','00000005-0000-4000-8000-00000000fb34',pg_temp.revision(),pg_temp.override_payload()->'entries',pg_temp.override_payload()->'fills',null)->>'ok','true','resubmission with retained override succeeds');
reset role;
select is((select count(*) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fb34' and team_id='00000015-0000-4000-8000-00000000fb34'),1::bigint,'replacement still seated after resubmit');
select is((select count(*) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fb34' and team_id='00000014-0000-4000-8000-00000000fb34'),0::bigint,'disqualified team absent after resubmit');
select * from finish();
rollback;
