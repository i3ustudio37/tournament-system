-- M30 CAND-02: withdraw_advancement_v1 contract (security, refusals, effects, recovery).
begin;
select plan(42);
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

-- Three groups of three, two qualifiers each: six-team draw with two byes.
insert into auth.users(id,email) values ('00000001-0000-4000-8000-00000000fa01','m30@example.test');
insert into public.tournaments(id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fa01','00000001-0000-4000-8000-00000000fa01','M30 reproduction','m30-reproduction');
insert into public.divisions(id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','Open',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000010-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','A',1);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000011-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','B',2);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000012-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','C',3);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000013-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','D',4);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000014-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','E',5);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000015-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','F',6);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000016-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','G',7);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000017-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','H',8);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000018-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','I',9);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000004-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',1,'Stage 1','round_robin','{"groupCount": 3, "advanceCount": 6, "tiebreakRule": "h2h-ratio-v1", "format": "round_robin", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}');
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000005-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',2,'Stage 2','single_elim','{"placementScope": 2, "pairingRule": "draw-v1", "byeRule": "draw", "format": "single_elim", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01',1,1);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',1,2);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',1,3);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01',2,4);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',2,5);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',2,6);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000016-0000-4000-8000-00000000fa01',3,7);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000017-0000-4000-8000-00000000fa01',3,8);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','00000018-0000-4000-8000-00000000fa01',3,9);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01',null,1);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01',null,2);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000016-0000-4000-8000-00000000fa01',null,3);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',null,4);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',null,5);
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000017-0000-4000-8000-00000000fa01',null,6);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000020-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r1:m1',1,1,'00000010-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000021-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r2:m1',2,1,'00000011-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',13,0,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000022-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g1:r3:m1',3,1,'00000010-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000023-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r1:m1',1,2,'00000013-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000024-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r2:m1',2,2,'00000014-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000025-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g2:r3:m1',3,2,'00000013-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000026-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g3:r1:m1',1,3,'00000016-0000-4000-8000-00000000fa01','00000017-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000027-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g3:r2:m1',2,3,'00000017-0000-4000-8000-00000000fa01','00000018-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values ('00000028-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000004-0000-4000-8000-00000000fa01','rr:g3:r3:m1',3,3,'00000016-0000-4000-8000-00000000fa01','00000018-0000-4000-8000-00000000fa01',13,7,'done',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000030-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m1',1,'00000010-0000-4000-8000-00000000fa01',null,'pending',null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000031-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m2',1,'00000011-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01','pending',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000032-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m3',1,'00000013-0000-4000-8000-00000000fa01',null,'pending',null);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000033-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r1:m4',1,'00000016-0000-4000-8000-00000000fa01','00000017-0000-4000-8000-00000000fa01','pending',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000034-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r2:m1',2,'00000010-0000-4000-8000-00000000fa01',null,'pending',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000035-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r2:m2',2,'00000013-0000-4000-8000-00000000fa01',null,'pending',1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values ('00000036-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','se:r3:m1',3,null,null,'pending',1);
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',1,'{"version": 1, "kind": "advancement", "method": "draw-v1", "pairingRule": "draw-v1", "byeRule": "draw", "sourceGroupCount": 3, "inputTeamIds": ["00000010-0000-4000-8000-00000000fa01", "00000011-0000-4000-8000-00000000fa01", "00000013-0000-4000-8000-00000000fa01", "00000014-0000-4000-8000-00000000fa01", "00000016-0000-4000-8000-00000000fa01", "00000017-0000-4000-8000-00000000fa01"], "qualified": [{"teamId": "00000010-0000-4000-8000-00000000fa01", "group": 1, "rank": 1}, {"teamId": "00000011-0000-4000-8000-00000000fa01", "group": 1, "rank": 2}, {"teamId": "00000013-0000-4000-8000-00000000fa01", "group": 2, "rank": 1}, {"teamId": "00000014-0000-4000-8000-00000000fa01", "group": 2, "rank": 2}, {"teamId": "00000016-0000-4000-8000-00000000fa01", "group": 3, "rank": 1}, {"teamId": "00000017-0000-4000-8000-00000000fa01", "group": 3, "rank": 2}], "fillers": [], "seeds": [{"teamId": "00000010-0000-4000-8000-00000000fa01", "group": 1, "rank": 1, "seed": 1, "source": "qualified"}, {"teamId": "00000013-0000-4000-8000-00000000fa01", "group": 2, "rank": 1, "seed": 2, "source": "qualified"}, {"teamId": "00000016-0000-4000-8000-00000000fa01", "group": 3, "rank": 1, "seed": 3, "source": "qualified"}, {"teamId": "00000011-0000-4000-8000-00000000fa01", "group": 1, "rank": 2, "seed": 4, "source": "qualified"}, {"teamId": "00000014-0000-4000-8000-00000000fa01", "group": 2, "rank": 2, "seed": 5, "source": "qualified"}, {"teamId": "00000017-0000-4000-8000-00000000fa01", "group": 3, "rank": 2, "seed": 6, "source": "qualified"}], "byeTeamIds": ["00000010-0000-4000-8000-00000000fa01", "00000013-0000-4000-8000-00000000fa01"], "firstRound": [{"matchKey": "se:r1:m1", "teamAId": "00000010-0000-4000-8000-00000000fa01", "teamBId": null}, {"matchKey": "se:r1:m2", "teamAId": "00000011-0000-4000-8000-00000000fa01", "teamBId": "00000014-0000-4000-8000-00000000fa01"}, {"matchKey": "se:r1:m3", "teamAId": "00000013-0000-4000-8000-00000000fa01", "teamBId": null}, {"matchKey": "se:r1:m4", "teamAId": "00000016-0000-4000-8000-00000000fa01", "teamBId": "00000017-0000-4000-8000-00000000fa01"}]}','00000001-0000-4000-8000-00000000fa01');
set session_replication_role=replica;
update public.tournaments set published_at=now(),is_public=true where id='00000002-0000-4000-8000-00000000fa01';
set session_replication_role=origin;
-- Restore fixture rows without rolling back pgTAP's assertion bookkeeping.
create temporary table original_matches as select * from public.matches where tournament_id='00000002-0000-4000-8000-00000000fa01';
create temporary table original_entries as select * from public.stage_entries where tournament_id='00000002-0000-4000-8000-00000000fa01';
create temporary table original_draws as select * from public.stage_draws where tournament_id='00000002-0000-4000-8000-00000000fa01';
create function pg_temp.restore_fixture() returns void language plpgsql as $$
begin
 set local session_replication_role=replica;
 delete from public.stage_draw_audits where tournament_id='00000002-0000-4000-8000-00000000fa01';
 delete from public.stage_draws where tournament_id='00000002-0000-4000-8000-00000000fa01';
 delete from public.stage_advancement_override_audits where tournament_id='00000002-0000-4000-8000-00000000fa01';
 delete from public.stage_advancement_overrides where tournament_id='00000002-0000-4000-8000-00000000fa01';
 delete from public.matches where tournament_id='00000002-0000-4000-8000-00000000fa01';
 delete from public.stage_entries where tournament_id='00000002-0000-4000-8000-00000000fa01';
 insert into public.matches select * from original_matches;
 insert into public.stage_entries select * from original_entries;
 insert into public.stage_draws select * from original_draws;
 set local session_replication_role=origin;
end; $$;

create function pg_temp.revision() returns bigint language sql stable as $$
 select schedule_revision from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'; $$;
create function pg_temp.draw() returns jsonb language sql stable as $$
 select snapshot from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current; $$;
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
 perform pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
 result:=public.correct_match_score_v2('00000002-0000-4000-8000-00000000fa01',pg_temp.score_payload('00000022-0000-4000-8000-00000000fa01',a,b,'done'));
 raise notice 'correct_match_score_v2: %',result;
 return result;
end; $$;

-- Second division of the same tournament: its receiving stage must be untouched.
set session_replication_role=replica;
insert into auth.users(id,email) values ('00000001-0000-4000-8000-00000000fa02','m30-other@example.test');
insert into public.divisions(id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa01','Second',2);
insert into public.teams(id,tournament_id,division_id,name,team_no) values ('00000040-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','J',10),('00000041-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','K',11);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values
 ('00000004-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02',1,'D2 Stage 1','round_robin','{"groupCount": 1, "advanceCount": 2, "tiebreakRule": "h2h-ratio-v1", "format": "round_robin", "pointsToWin": 13, "time": {"mode": "timed", "minutes": 30, "bufferMinutes": 5}}'),
 ('00000005-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02',2,'D2 Stage 2','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values
 ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','00000004-0000-4000-8000-00000000fa02','00000040-0000-4000-8000-00000000fa02',1,1),('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','00000004-0000-4000-8000-00000000fa02','00000041-0000-4000-8000-00000000fa02',1,2),
 ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','00000005-0000-4000-8000-00000000fa02','00000040-0000-4000-8000-00000000fa02',null,1),('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','00000005-0000-4000-8000-00000000fa02','00000041-0000-4000-8000-00000000fa02',null,2);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,group_no,team_a_id,team_b_id,score_a,score_b,status,court_no) values
 ('00000050-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','00000004-0000-4000-8000-00000000fa02','rr:g1:r1:m1',1,1,'00000040-0000-4000-8000-00000000fa02','00000041-0000-4000-8000-00000000fa02',13,7,'done',2);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no) values
 ('00000051-0000-4000-8000-00000000fa02','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','00000005-0000-4000-8000-00000000fa02','se:r1:m1',1,'00000040-0000-4000-8000-00000000fa02','00000041-0000-4000-8000-00000000fa02','pending',2);
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by) values
 ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa02','00000005-0000-4000-8000-00000000fa02',1,'{"version": 1, "kind": "advancement"}','00000001-0000-4000-8000-00000000fa01');
-- A foreign tournament owned by another user.
insert into public.tournaments(id,owner_id,name,public_slug) values ('00000002-0000-4000-8000-00000000fa03','00000001-0000-4000-8000-00000000fa02','M30 foreign','m30-foreign');
insert into public.divisions(id,tournament_id,name,division_order) values ('00000003-0000-4000-8000-00000000fa03','00000002-0000-4000-8000-00000000fa03','Open',1);
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000005-0000-4000-8000-00000000fa03','00000002-0000-4000-8000-00000000fa03','00000003-0000-4000-8000-00000000fa03',2,'Foreign','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
set session_replication_role=origin;
-- restore_fixture() rebuilds the whole tournament from these copies.
insert into original_matches select * from public.matches where division_id='00000003-0000-4000-8000-00000000fa02';
insert into original_entries select * from public.stage_entries where division_id='00000003-0000-4000-8000-00000000fa02';
insert into original_draws select * from public.stage_draws where division_id='00000003-0000-4000-8000-00000000fa02';
create temporary table div2_before as select
 (select jsonb_agg(jsonb_build_array(stage_id,team_id,seed_in_stage) order by stage_id,team_id) from public.stage_entries where division_id='00000003-0000-4000-8000-00000000fa02') entries,
 (select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,status,score_a,score_b) order by id) from public.matches where division_id='00000003-0000-4000-8000-00000000fa02') matches,
 (select jsonb_agg(jsonb_build_array(stage_id,version,is_current,snapshot) order by stage_id,version) from public.stage_draws where division_id='00000003-0000-4000-8000-00000000fa02') draws;
create function pg_temp.div2_state() returns jsonb language sql stable as $$ select jsonb_build_array(
 (select jsonb_agg(jsonb_build_array(stage_id,team_id,seed_in_stage) order by stage_id,team_id) from public.stage_entries where division_id='00000003-0000-4000-8000-00000000fa02'),
 (select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,status,score_a,score_b) order by id) from public.matches where division_id='00000003-0000-4000-8000-00000000fa02'),
 (select jsonb_agg(jsonb_build_array(stage_id,version,is_current,snapshot) order by stage_id,version) from public.stage_draws where division_id='00000003-0000-4000-8000-00000000fa02')); $$;
create function pg_temp.wd(p_stage uuid,p_rev bigint,p_user uuid default '00000001-0000-4000-8000-00000000fa01',p_tid uuid default '00000002-0000-4000-8000-00000000fa01') returns jsonb language plpgsql as $$
declare result jsonb;
begin
 perform pg_temp.begin_request(p_user);
 result:=public.withdraw_advancement_v1(p_tid,p_stage,p_rev);
 raise notice 'withdraw_advancement_v1: %',result;
 return result;
end; $$;
-- Same call without resetting the per-transaction revision markers.
create function pg_temp.wd_again(p_rev bigint) returns jsonb language sql as $$
 select public.withdraw_advancement_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',p_rev); $$;
create function pg_temp.original_payload() returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'entries',(select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage) order by seed_in_stage) from pg_temp.original_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
  'fills',(select jsonb_agg(jsonb_build_object('match_id',id,'team_a_id',team_a_id,'team_b_id',team_b_id) order by id) from pg_temp.original_matches where stage_id='00000005-0000-4000-8000-00000000fa01'),
  'snapshot',(select snapshot from pg_temp.original_draws where stage_id='00000005-0000-4000-8000-00000000fa01')); $$;
revoke execute on function pg_temp.original_payload() from public;
grant execute on function pg_temp.original_payload() to authenticated;
create function pg_temp.apply_original() returns jsonb language plpgsql as $$
declare payload jsonb := pg_temp.original_payload(); result jsonb;
begin
 perform pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
 result:=public.apply_advancement_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',pg_temp.revision(),payload->'entries',payload->'fills',payload->'snapshot');
 raise notice 'apply_advancement_v1: %',result;
 return result;
end; $$;
create function pg_temp.s1_state() returns jsonb language sql stable as $$ select jsonb_build_array(
 (select jsonb_agg(jsonb_build_array(team_id,group_no,seed_in_stage) order by seed_in_stage) from public.stage_entries where stage_id='00000004-0000-4000-8000-00000000fa01'),
 (select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,score_a,score_b,status) order by id) from public.matches where stage_id='00000004-0000-4000-8000-00000000fa01')); $$;
create function pg_temp.cand01_state() returns jsonb language sql stable as $$
 select jsonb_build_object(
  'matches',(select jsonb_agg(jsonb_build_array(id,team_a_id,team_b_id,score_a,score_b,status) order by id) from public.matches where tournament_id='00000002-0000-4000-8000-00000000fa01'),
  'entries',(select jsonb_agg(jsonb_build_array(stage_id,team_id,group_no,seed_in_stage) order by stage_id,team_id) from public.stage_entries where tournament_id='00000002-0000-4000-8000-00000000fa01'),
  'draws',(select jsonb_agg(jsonb_build_array(stage_id,version,is_current) order by stage_id,version) from public.stage_draws where tournament_id='00000002-0000-4000-8000-00000000fa01'),
  'audits',(select count(*) from public.stage_draw_audits where tournament_id='00000002-0000-4000-8000-00000000fa01'),
  'revision',pg_temp.revision()); $$;
create temporary table s1_before as select pg_temp.s1_state() as state;

-- Function hardening.
select is((select proowner::regrole::text from pg_proc where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure),'postgres','withdraw owner is postgres');
select ok((select prosecdef from pg_proc where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure),'withdraw is security definer');
select ok((select proconfig from pg_proc where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure) @> array['search_path=""'],'withdraw pins search_path to empty');
select ok(not has_function_privilege('anon','public.withdraw_advancement_v1(uuid,uuid,bigint)','execute'),'anon has no execute on withdraw');
select ok(not has_function_privilege('service_role','public.withdraw_advancement_v1(uuid,uuid,bigint)','execute'),'service_role has no execute on withdraw');
select ok(has_function_privilege('authenticated','public.withdraw_advancement_v1(uuid,uuid,bigint)','execute'),'authenticated has execute on withdraw');
select ok(not exists(select 1 from pg_proc,aclexplode(proacl) a where oid='public.withdraw_advancement_v1(uuid,uuid,bigint)'::regprocedure and a.grantee=0),'PUBLIC has no execute on withdraw');
set local role anon;
select throws_ok($q$select public.withdraw_advancement_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',1)$q$,'42501',null,'anon cannot call withdraw');
reset role;

-- Refusals leave everything unchanged.
create temporary table refusal_before as select pg_temp.cand01_state() as state;
set local role authenticated;
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision(),'00000001-0000-4000-8000-00000000fa02')->>'code','not_found','non-owner gets not_found');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
select is(pg_temp.wd('00000099-0000-4000-8000-00000000fa01',pg_temp.revision())->>'code','not_found','unknown stage gets not_found');
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa03',pg_temp.revision())->>'code','not_found','stage of another tournament gets not_found');
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision()-1)->>'code','stale_revision','older revision is stale');
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision()+1)->>'code','stale_revision','newer revision is stale');
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',null)->>'code','stale_revision','null revision is stale');
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',9223372036854775807)->>'code','stale_revision','bigint ceiling revision is stale');
select is(pg_temp.wd('00000004-0000-4000-8000-00000000fa01',pg_temp.revision())->>'code','not_submitted','first stage withdraw is not_submitted');
reset role;
set session_replication_role=replica;
update public.matches set status='playing',actual_started_at=now() where id='00000031-0000-4000-8000-00000000fa01';
set session_replication_role=origin;
set local role authenticated;
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision())->>'code','already_started','started receiving match gets already_started');
reset role;
set session_replication_role=replica;
update public.matches set status='pending',actual_started_at=null where id='00000031-0000-4000-8000-00000000fa01';
set session_replication_role=origin;
select is(pg_temp.cand01_state(),(select state from refusal_before),'refusals leave entries, draw, audits and revision unchanged');

-- Success.
create temporary table rev_before as select pg_temp.revision() as rev;
grant select on rev_before to authenticated;
set local role authenticated;
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision()),jsonb_build_object('version',1,'ok',true,'revision',(select rev from rev_before)+1),'withdraw succeeds and returns the next revision');
reset role;
select is(pg_temp.revision(),(select rev from rev_before)+1,'withdraw bumps the revision once');
select is((select count(*) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),0::bigint,'withdraw deletes receiving entries');
select is((select count(*) from public.matches where stage_id='00000005-0000-4000-8000-00000000fa01' and (team_a_id is not null or team_b_id is not null)),0::bigint,'withdraw unseats every receiving match');
select is((select count(*) from public.matches where stage_id='00000005-0000-4000-8000-00000000fa01'),7::bigint,'withdraw keeps receiving match rows');
select is(pg_temp.s1_state(),(select state from s1_before),'withdraw leaves the source stage untouched');
select is((select jsonb_agg(jsonb_build_array(version,is_current)) from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01'),'[[1,false]]'::jsonb,'withdraw keeps draw history and clears is_current');
select is((select jsonb_agg(jsonb_build_array(stage_id,stage_name,actor,reason,prev_version,next_version,prev_groups=(select snapshot from original_draws where stage_id='00000005-0000-4000-8000-00000000fa01'),next_groups))
 from public.stage_draw_audits where tournament_id='00000002-0000-4000-8000-00000000fa01'),
 jsonb_build_array(jsonb_build_array('00000005-0000-4000-8000-00000000fa01','Stage 2','00000001-0000-4000-8000-00000000fa01','撤回晉級',1,null,true,null)),'withdraw writes one audit row for the target stage');
select is(pg_temp.div2_state(),(select jsonb_build_array(entries,matches,draws) from div2_before),'withdraw leaves the other division untouched');
set local role authenticated;
select is(pg_temp.wd_again(pg_temp.revision())->>'code','invalid_transaction_state','second withdraw in the same request is invalid_transaction_state');
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision())->>'code','not_submitted','withdraw after withdraw is not_submitted');

-- Recovery: correct then resubmit.
select is(pg_temp.correct(13,9)->>'code','applied','correction applies after withdraw');
select lives_ok($q$select pg_temp.require_ok(pg_temp.apply_original())$q$,'resubmission succeeds after withdraw');
reset role;
select is((select count(*) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),6::bigint,'resubmitted entries are 6');
select is((select version from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),2,'resubmission creates draw version 2');

-- Overrides survive a withdraw.
set session_replication_role=replica;
insert into public.stage_advancement_overrides(tournament_id,stage_id,team_id,kind,replacement_team_id,created_by) values ('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01','withdrawn','00000015-0000-4000-8000-00000000fa01','00000001-0000-4000-8000-00000000fa01');
set session_replication_role=origin;
create temporary table overrides_before as select jsonb_agg(to_jsonb(o) order by o.id) as rows from public.stage_advancement_overrides o where tournament_id='00000002-0000-4000-8000-00000000fa01';
set local role authenticated;
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision())->>'ok','true','withdraw of resubmitted advancement succeeds');
reset role;
select is((select jsonb_agg(to_jsonb(o) order by o.id) from public.stage_advancement_overrides o where tournament_id='00000002-0000-4000-8000-00000000fa01'),(select rows from overrides_before),'withdraw keeps advancement overrides');
select pg_temp.restore_fixture();

-- Later stages of the same division are covered by the started check and the clear.
set session_replication_role=replica;
insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config) values ('00000006-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',3,'Stage 3','single_elim','{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}');
insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000006-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01',null,1);
insert into public.matches(id,tournament_id,division_id,stage_id,match_key,round_no,team_a_id,team_b_id,status,court_no,actual_started_at) values
 ('00000060-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000006-0000-4000-8000-00000000fa01','se:r1:m1',1,'00000010-0000-4000-8000-00000000fa01',null,'playing',null,now());
insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by) values ('00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01','00000006-0000-4000-8000-00000000fa01',1,'{"version": 1, "kind": "advancement"}','00000001-0000-4000-8000-00000000fa01');
set session_replication_role=origin;
set local role authenticated;
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision())->>'code','already_started','started match in a later stage blocks withdraw');
reset role;
set session_replication_role=replica;
update public.matches set status='pending',actual_started_at=null where stage_id='00000006-0000-4000-8000-00000000fa01';
set session_replication_role=origin;
set local role authenticated;
select is(pg_temp.wd('00000005-0000-4000-8000-00000000fa01',pg_temp.revision())->>'ok','true','withdraw succeeds with an unstarted later stage');
reset role;
select is((select count(*) from public.stage_entries where stage_id='00000006-0000-4000-8000-00000000fa01'),0::bigint,'withdraw clears later-stage entries');
select is((select count(*) from public.matches where stage_id='00000006-0000-4000-8000-00000000fa01' and (team_a_id is not null or team_b_id is not null)),0::bigint,'withdraw unseats later-stage matches');
select is((select count(*) from public.stage_draws where stage_id in ('00000005-0000-4000-8000-00000000fa01','00000006-0000-4000-8000-00000000fa01') and is_current),0::bigint,'withdraw clears later-stage current draw');
select is((select array_agg(stage_id) from public.stage_draw_audits where tournament_id='00000002-0000-4000-8000-00000000fa01'),array['00000005-0000-4000-8000-00000000fa01'::uuid],'withdraw audits only the target stage');
select is(pg_temp.div2_state(),(select jsonb_build_array(entries,matches,draws) from div2_before),'other division still untouched');
select * from finish();
rollback;