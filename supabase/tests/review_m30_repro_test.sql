-- M30 review reproduction, rewritten for the approved "refuse + withdraw/resubmit" semantics.
-- On M24 (without M30) this file must still reach finish(); only the six
-- "M24 red" assertions listed in docs/review-m30-plan.md are required to fail there.
-- withdraw_advancement_v1 is only reached through EXECUTE in pg_temp.withdraw().
begin;
select plan(29);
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
-- Dynamic call: on M24 the function does not exist; report the SQLSTATE as a
-- value instead of aborting the pgTAP transaction.
create function pg_temp.withdraw() returns text language plpgsql as $$
declare result jsonb;
begin
 perform pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
 execute 'select public.withdraw_advancement_v1($1,$2,$3)' into result
  using '00000002-0000-4000-8000-00000000fa01'::uuid,'00000005-0000-4000-8000-00000000fa01'::uuid,pg_temp.revision();
 raise notice 'withdraw_advancement_v1: %',result;
 return case when result->'ok'='true'::jsonb then 'ok' else coalesce(result->>'code','null_result') end;
exception when others then
 return 'error:'||sqlstate;
end; $$;
create function pg_temp.apply_adv(entries jsonb,fills jsonb,snap jsonb) returns jsonb language plpgsql as $$
declare result jsonb;
begin
 perform pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
 result:=public.apply_advancement_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',pg_temp.revision(),entries,fills,snap);
 raise notice 'apply_advancement_v1: %',result;
 return result;
end; $$;
-- Everything a refused correction must leave untouched.
create function pg_temp.cand01_state() returns jsonb language sql stable as $$
 select jsonb_build_object(
  'score',(select jsonb_build_array(score_a,score_b,status) from public.matches where id='00000022-0000-4000-8000-00000000fa01'),
  'entries',(select jsonb_agg(jsonb_build_array(team_id,group_no,seed_in_stage) order by seed_in_stage) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
  'draw',(select jsonb_build_array(version,snapshot) from public.stage_draws where stage_id='00000005-0000-4000-8000-00000000fa01' and is_current),
  'audits',(select count(*) from public.stage_draw_audits where tournament_id='00000002-0000-4000-8000-00000000fa01'),
  'revision',pg_temp.revision()); $$;
-- Original submitted payload (read from the fixture copies as the test owner).
create function pg_temp.original_payload() returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'entries',(select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage) order by seed_in_stage) from pg_temp.original_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
  'fills',(select jsonb_agg(jsonb_build_object('match_id',id,'team_a_id',team_a_id,'team_b_id',team_b_id) order by id) from pg_temp.original_matches where stage_id='00000005-0000-4000-8000-00000000fa01'),
  'snapshot',(select snapshot from pg_temp.original_draws where stage_id='00000005-0000-4000-8000-00000000fa01')); $$;
revoke execute on function pg_temp.original_payload() from public;
grant execute on function pg_temp.original_payload() to authenticated;

select ok(private.advancement_snapshot_valid_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',
 (select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage)) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
 '[]'::jsonb,pg_temp.draw()),'fixture saved draw passes the production snapshot validator');

-- CAND-01(2): A exits, B moves r2 -> r1, C enters at r2. Receiving
-- elimination has its saved draw and bye, but no match has started.

select is((select count(*) from public.matches where stage_id='00000005-0000-4000-8000-00000000fa01' and
 (status<>'pending' or score_a is not null or score_b is not null or actual_started_at is not null)),0::bigint,'CAND-01 receiving stage has zero started matches');
create temporary table cand01_before as select pg_temp.cand01_state() as state;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(pg_temp.correct(0,13)->>'code','advancement_tie','CAND-01 correction that breaks saved labels/byes is refused');
reset role;
select is(pg_temp.cand01_state(),(select state from cand01_before),'CAND-01 refused correction leaves score, entries, draw, audits and revision unchanged');
select is((select array_agg(x->>'team_id' order by (x->>'rank')::int) from jsonb_array_elements(
 private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') x where x->>'group'='1'),
 array['00000010-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01'],'CAND-01 refused correction leaves source ranking A1 B2 C3');

-- Recovery: withdraw -> correct -> resubmit with a fresh legal draw.
set local role authenticated;
select is(pg_temp.withdraw(),'ok','CAND-01 withdraw_advancement_v1 succeeds');
select is(pg_temp.correct(0,13)->>'code','applied','CAND-01 correction applies after withdraw');
reset role;
select is((select array_agg(x->>'team_id' order by (x->>'rank')::int) from jsonb_array_elements(
 private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') x where x->>'group'='1'),
 array['00000011-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01','00000010-0000-4000-8000-00000000fa01'],'CAND-01 corrected source ranking is B1 C2 A3');
set local role authenticated;
select lives_ok($q$select pg_temp.require_ok(pg_temp.apply_adv(
 '[{"team_id": "00000011-0000-4000-8000-00000000fa01", "group_no": null, "seed_in_stage": 1}, {"team_id": "00000013-0000-4000-8000-00000000fa01", "group_no": null, "seed_in_stage": 2}, {"team_id": "00000016-0000-4000-8000-00000000fa01", "group_no": null, "seed_in_stage": 3}, {"team_id": "00000012-0000-4000-8000-00000000fa01", "group_no": null, "seed_in_stage": 4}, {"team_id": "00000014-0000-4000-8000-00000000fa01", "group_no": null, "seed_in_stage": 5}, {"team_id": "00000017-0000-4000-8000-00000000fa01", "group_no": null, "seed_in_stage": 6}]',
 '[{"match_id": "00000030-0000-4000-8000-00000000fa01", "team_a_id": "00000011-0000-4000-8000-00000000fa01", "team_b_id": null}, {"match_id": "00000031-0000-4000-8000-00000000fa01", "team_a_id": "00000012-0000-4000-8000-00000000fa01", "team_b_id": "00000014-0000-4000-8000-00000000fa01"}, {"match_id": "00000032-0000-4000-8000-00000000fa01", "team_a_id": "00000013-0000-4000-8000-00000000fa01", "team_b_id": null}, {"match_id": "00000033-0000-4000-8000-00000000fa01", "team_a_id": "00000016-0000-4000-8000-00000000fa01", "team_b_id": "00000017-0000-4000-8000-00000000fa01"}, {"match_id": "00000034-0000-4000-8000-00000000fa01", "team_a_id": "00000011-0000-4000-8000-00000000fa01", "team_b_id": null}, {"match_id": "00000035-0000-4000-8000-00000000fa01", "team_a_id": "00000013-0000-4000-8000-00000000fa01", "team_b_id": null}, {"match_id": "00000036-0000-4000-8000-00000000fa01", "team_a_id": null, "team_b_id": null}]',
 '{"version": 1, "kind": "advancement", "method": "draw-v1", "pairingRule": "draw-v1", "byeRule": "draw", "sourceGroupCount": 3, "inputTeamIds": ["00000011-0000-4000-8000-00000000fa01", "00000012-0000-4000-8000-00000000fa01", "00000013-0000-4000-8000-00000000fa01", "00000014-0000-4000-8000-00000000fa01", "00000016-0000-4000-8000-00000000fa01", "00000017-0000-4000-8000-00000000fa01"], "qualified": [{"teamId": "00000011-0000-4000-8000-00000000fa01", "group": 1, "rank": 1}, {"teamId": "00000012-0000-4000-8000-00000000fa01", "group": 1, "rank": 2}, {"teamId": "00000013-0000-4000-8000-00000000fa01", "group": 2, "rank": 1}, {"teamId": "00000014-0000-4000-8000-00000000fa01", "group": 2, "rank": 2}, {"teamId": "00000016-0000-4000-8000-00000000fa01", "group": 3, "rank": 1}, {"teamId": "00000017-0000-4000-8000-00000000fa01", "group": 3, "rank": 2}], "fillers": [], "seeds": [{"teamId": "00000011-0000-4000-8000-00000000fa01", "group": 1, "rank": 1, "seed": 1, "source": "qualified"}, {"teamId": "00000013-0000-4000-8000-00000000fa01", "group": 2, "rank": 1, "seed": 2, "source": "qualified"}, {"teamId": "00000016-0000-4000-8000-00000000fa01", "group": 3, "rank": 1, "seed": 3, "source": "qualified"}, {"teamId": "00000012-0000-4000-8000-00000000fa01", "group": 1, "rank": 2, "seed": 4, "source": "qualified"}, {"teamId": "00000014-0000-4000-8000-00000000fa01", "group": 2, "rank": 2, "seed": 5, "source": "qualified"}, {"teamId": "00000017-0000-4000-8000-00000000fa01", "group": 3, "rank": 2, "seed": 6, "source": "qualified"}], "byeTeamIds": ["00000011-0000-4000-8000-00000000fa01", "00000013-0000-4000-8000-00000000fa01"], "firstRound": [{"matchKey": "se:r1:m1", "teamAId": "00000011-0000-4000-8000-00000000fa01", "teamBId": null}, {"matchKey": "se:r1:m2", "teamAId": "00000012-0000-4000-8000-00000000fa01", "teamBId": "00000014-0000-4000-8000-00000000fa01"}, {"matchKey": "se:r1:m3", "teamAId": "00000013-0000-4000-8000-00000000fa01", "teamBId": null}, {"matchKey": "se:r1:m4", "teamAId": "00000016-0000-4000-8000-00000000fa01", "teamBId": "00000017-0000-4000-8000-00000000fa01"}]}'))$q$,
 'CAND-01 resubmission with corrected labels succeeds');
reset role;
select is((select x->>'rank' from jsonb_array_elements(pg_temp.draw()->'qualified') x where x->>'teamId'='00000011-0000-4000-8000-00000000fa01'),'1','CAND-01 retained B must be labelled r1');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.draw()->'qualified') x
 join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=x->>'teamId' where x->'rank'<>r->'rank' or x->'group'<>r->'group'),
 'CAND-01 all qualifier labels agree with corrected source ranks');
select ok(not exists(select 1 from jsonb_array_elements(pg_temp.draw()->'seeds') x
 join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=x->>'teamId' where x->'rank'<>r->'rank' or x->'group'<>r->'group'),
 'CAND-01 all seed labels agree with corrected source ranks');
select is((select count(*) from (select x->>'group',x->>'rank' from jsonb_array_elements(pg_temp.draw()->'qualified') x
 group by 1,2 having count(*)>1) duplicated),0::bigint,'CAND-01 no duplicate group/rank seats');
select ok(not exists(select 1 from jsonb_array_elements_text(pg_temp.draw()->'byeTeamIds') b(team_id)
 join jsonb_array_elements(private.score_stage_ranking_v1('00000004-0000-4000-8000-00000000fa01',null,null,null,null,null)->'ranking') r
 on r->>'team_id'=b.team_id where r->>'rank'<>'1'),'CAND-01 byes only go to actual group winners');
select ok(private.advancement_snapshot_valid_v1('00000002-0000-4000-8000-00000000fa01','00000005-0000-4000-8000-00000000fa01',
 (select jsonb_agg(jsonb_build_object('team_id',team_id,'group_no',group_no,'seed_in_stage',seed_in_stage)) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),
 '[]'::jsonb,pg_temp.draw()),'CAND-01 fresh direct adjustment persists a valid snapshot');
select pg_temp.restore_fixture();

-- CAND-02: proposed 7:13 creates a perfectly tied three-way cycle.
-- A blocked correction leaves the original scores in place; test recovery
-- against that real persisted state, never by saving the refused score as admin.

set session_replication_role=replica;
update public.matches set score_b=7 where id='00000021-0000-4000-8000-00000000fa01';
update public.stages set config=config-'crossGroupRule' where id='00000004-0000-4000-8000-00000000fa01';
set session_replication_role=origin;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select is(pg_temp.correct(7,13)->>'code','advancement_tie','CAND-02 unresolved qualifying tie blocks correction');
reset role;
select is((select score_a from public.matches where id='00000022-0000-4000-8000-00000000fa01'),13,'CAND-02 refused correction leaves original score');
set local role authenticated;
select throws_ok($q$select pg_temp.require_ok(public.record_tie_resolution_v1('00000002-0000-4000-8000-00000000fa01',pg_temp.revision(),'00000004-0000-4000-8000-00000000fa01','group',1,
 array['00000010-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01']::uuid[],'lot','M30 reproduction'))$q$,'P0001','advancement_submitted','CAND-02 tie resolution refuses submitted advancement');
select is(pg_temp.withdraw(),'ok','CAND-02 withdraw_advancement_v1 succeeds');
select is(pg_temp.correct(7,13)->>'code','applied','CAND-02 correction applies after withdraw');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
select lives_ok($q$select pg_temp.require_ok(public.record_tie_resolution_v1('00000002-0000-4000-8000-00000000fa01',pg_temp.revision(),'00000004-0000-4000-8000-00000000fa01','group',1,
 array['00000010-0000-4000-8000-00000000fa01','00000011-0000-4000-8000-00000000fa01','00000012-0000-4000-8000-00000000fa01']::uuid[],'lot','M30 reproduction'))$q$,'CAND-02 tie resolution succeeds after withdraw');
select lives_ok($q$select pg_temp.require_ok(pg_temp.apply_adv(
 pg_temp.original_payload()->'entries',pg_temp.original_payload()->'fills',pg_temp.original_payload()->'snapshot'))$q$,
 'CAND-02 resubmission after tie resolution succeeds');
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
select throws_ok($q$select pg_temp.require_ok(public.persist_tournament_schedule('00000002-0000-4000-8000-00000000fa01',pg_temp.revision(),'{"version":1,"stages":[]}'))$q$,
 'P0001','tournament_published','CAND-02 published schedule cannot be regenerated (guard precedes payload validation)');
reset role;
select is((select count(*) from public.stage_entries where stage_id='00000005-0000-4000-8000-00000000fa01'),6::bigint,'CAND-02 resubmitted receiving entries are 6');
select is((select score_a from public.matches where id='00000022-0000-4000-8000-00000000fa01'),7,'CAND-02 corrected score is persisted after recovery');
select pg_temp.restore_fixture();

-- CAND-04: owner INSERT remains granted after M29. Existing placed
-- schedules prevent no_schedule/unplaced_matches masking the empty-stage omission.

set session_replication_role=replica;
update public.tournaments set published_at=null,is_public=false where id='00000002-0000-4000-8000-00000000fa01';
update public.matches set scheduled_at='2026-12-12 01:00:00+00'::timestamptz + round_no*interval '1 hour' + group_no*interval '1 minute'
 where stage_id='00000004-0000-4000-8000-00000000fa01';
update public.matches set court_no=null,scheduled_at=null where stage_id='00000005-0000-4000-8000-00000000fa01'
 and (team_a_id is null or team_b_id is null);
update public.matches set scheduled_at='2026-12-12 10:00:00+00'::timestamptz +
 (row_number_offset.n)*interval '1 hour'
 from (values ('00000031-0000-4000-8000-00000000fa01'::uuid,1),('00000033-0000-4000-8000-00000000fa01'::uuid,2)) row_number_offset(id,n)
 where public.matches.id=row_number_offset.id;
set session_replication_role=origin;
select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
set local role authenticated;
select lives_ok($q$insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
 values ('00000006-0000-4000-8000-00000000fa01','00000002-0000-4000-8000-00000000fa01','00000003-0000-4000-8000-00000000fa01',3,'Owner inserted empty stage','single_elim',
 '{"format":"single_elim","pointsToWin":13,"placementScope":2,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}')$q$,'CAND-04 owner can directly INSERT an empty stage');
select is((select array_agg(st.id order by st.id) from public.stages st
 where st.tournament_id='00000002-0000-4000-8000-00000000fa01' and not exists(select 1 from public.matches m where m.stage_id=st.id)),
 array['00000006-0000-4000-8000-00000000fa01']::uuid[],'CAND-04 only the owner-inserted stage lacks matches');

select pg_temp.begin_request('00000001-0000-4000-8000-00000000fa01');
select throws_ok($q$select pg_temp.require_ok(public.publish_tournament('00000002-0000-4000-8000-00000000fa01',pg_temp.revision()))$q$,
 null,null,'CAND-04 publish must reject when any stage has no matches');
reset role;
select is((select is_public from public.tournaments where id='00000002-0000-4000-8000-00000000fa01'),false,'CAND-04 incomplete tournament must remain unpublished');
-- Outer rollback below discards the publication and all fixtures.
select * from finish();
rollback;
