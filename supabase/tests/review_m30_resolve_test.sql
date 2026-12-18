-- M30 CAND-01(2): in-scope corrections that remain legal are relabelled and written.
begin;
select plan(27);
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
create function pg_temp.correct_match(m uuid,a integer,b integer) returns jsonb language plpgsql as $$
declare result jsonb;
begin
 perform pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
 result:=public.correct_match_score_v2('00000002-0000-4000-8000-00000000fa01',pg_temp.score_payload(m,a,b,'done'));
 raise notice 'correct_match_score_v2: %',result;
 return result;
end; $$;
select ok(private.advancement_snapshot_valid_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',
 (select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage)) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
 '[]'::jsonb,pg_temp.draw()),'fixture saved draw passes the validator');

-- (a) Zero started, same qualifiers, group 3 ranks swap (G1 H2 -> H1 G2); byes A/D stay legal.
set local role authenticated;
select is(pg_temp.correct_match('00000026-0000-4000-8000-00000000fa01',7,13)->>'code','applied','(a) same-batch rank swap correction is applied');
reset role;
select is((select array[score_a,score_b] from public.matches where id='00000026-0000-4000-8000-00000000fa01'),array[7,13],'(a) corrected score is persisted');
select is((select array_agg(x->>'team_id' order by (x->>'rank')::int) from jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') x where x->>'group'='3'),array['00000017-0000-4000-8000-00000000fa01','00000016-0000-4000-8000-00000000fa01','00000018-0000-4000-8000-00000000fa01'],'(a) corrected group 3 ranking is H1 G2 I3');
select is((select jsonb_build_array(x->'group',x->'rank') from jsonb_array_elements(pg_temp.draw()->'qualified') x where x->>'teamId'='00000016-0000-4000-8000-00000000fa01'),'[3,2]'::jsonb,'(a) G is relabelled group 3 rank 2');
select is((select jsonb_build_array(x->'group',x->'rank') from jsonb_array_elements(pg_temp.draw()->'qualified') x where x->>'teamId'='00000017-0000-4000-8000-00000000fa01'),'[3,1]'::jsonb,'(a) H is relabelled group 3 rank 1');
select is((select array_agg(team_id order by seed_in_stage) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),array['00000010-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01','00000016-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01','00000017-0000-4000-8000-00000000fa01']::uuid[],'(a) receiving entries keep the same teams and seeds');
select is((select array[team_a_id,team_b_id] from public.matches where id='00000033-0000-4000-8000-00000000fa01'),array['00000016-0000-4000-8000-00000000fa01','00000017-0000-4000-8000-00000000fa01']::uuid[],'(a) first-round match keeps G vs H');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.draw()->'qualified') x join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=x->>'teamId' where x->'rank'<>r->'rank' or x->'group'<>r->'group'),'(a) qualifier labels agree with corrected ranks');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.draw()->'seeds') x join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=x->>'teamId' where x->'rank'<>r->'rank' or x->'group'<>r->'group'),'(a) seed labels agree with corrected ranks');
select is((select count(*) from (select x->>'group',x->>'rank' from jsonb_array_elements(pg_temp.draw()->'qualified') x group by 1,2 having count(*)>1) d),0::bigint,'(a) no duplicate group/rank seats');
select ok(not exists(select 1 from jsonb_array_elements_text(pg_temp.draw()->'byeTeamIds') b(team_id) join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=b.team_id where r->>'rank'<>'1'),'(a) byes only go to group winners');
select ok(private.advancement_snapshot_valid_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',
 (select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage)) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
 '[]'::jsonb,pg_temp.draw()),'(a) persisted snapshot passes the validator');
select is((select count(*) from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),1::bigint,'(a) exactly one current draw');
select pg_temp.restore_fixture();

-- (b) Zero started, group 2 rank 2 changes hands (E -> F): legal swap.
set local role authenticated;
select is(pg_temp.correct_match('00000024-0000-4000-8000-00000000fa01',7,13)->>'code','applied','(b) legal swap correction is applied');
reset role;
select is((select array_agg(x->>'team_id' order by (x->>'rank')::int) from jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') x where x->>'group'='2'),array['00000013-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01','00000014-0000-4000-8000-00000000fa01'],'(b) corrected group 2 ranking is D1 F2 E3');
select is((select array_agg(team_id order by seed_in_stage) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),array['00000010-0000-4000-8000-00000000fa01','00000013-0000-4000-8000-00000000fa01','00000016-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01','00000017-0000-4000-8000-00000000fa01']::uuid[],'(b) F takes the seat E held');
select is((select array[team_a_id,team_b_id] from public.matches where id='00000031-0000-4000-8000-00000000fa01'),array['00000011-0000-4000-8000-00000000fa01','00000015-0000-4000-8000-00000000fa01']::uuid[],'(b) first-round match becomes B vs F');
select is((select jsonb_build_array(x->'group',x->'rank') from jsonb_array_elements(pg_temp.draw()->'qualified') x where x->>'teamId'='00000015-0000-4000-8000-00000000fa01'),'[2,2]'::jsonb,'(b) F is labelled group 2 rank 2');
select ok((select jsonb_build_array(x->'group',x->'rank') from jsonb_array_elements(pg_temp.draw()->'qualified') x where x->>'teamId'='00000014-0000-4000-8000-00000000fa01') is null,'(b) E is no longer a qualifier');
select ok(pg_temp.draw()->'inputTeamIds' ? '00000015-0000-4000-8000-00000000fa01' and not (pg_temp.draw()->'inputTeamIds' ? '00000014-0000-4000-8000-00000000fa01'),'(b) snapshot inputs swap E for F');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.draw()->'qualified') x join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=x->>'teamId' where x->'rank'<>r->'rank' or x->'group'<>r->'group'),'(b) qualifier labels agree with corrected ranks');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.draw()->'seeds') x join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=x->>'teamId' where x->'rank'<>r->'rank' or x->'group'<>r->'group'),'(b) seed labels agree with corrected ranks');
select is((select count(*) from (select x->>'group',x->>'rank' from jsonb_array_elements(pg_temp.draw()->'qualified') x group by 1,2 having count(*)>1) d),0::bigint,'(b) no duplicate group/rank seats');
select ok(not exists(select 1 from jsonb_array_elements_text(pg_temp.draw()->'byeTeamIds') b(team_id) join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=b.team_id where r->>'rank'<>'1'),'(b) byes only go to group winners');
select ok(private.advancement_snapshot_valid_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',
 (select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage)) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
 '[]'::jsonb,pg_temp.draw()),'(b) persisted snapshot passes the validator');
select is((select count(*) from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),1::bigint,'(b) exactly one current draw');
select * from finish();
rollback;