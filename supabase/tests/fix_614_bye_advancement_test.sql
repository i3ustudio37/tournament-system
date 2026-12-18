-- Standalone on a migrated local database. Both versions use the same fixtures.
begin;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable strict as $$
  select ('61400000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create function pg_temp.team(event integer, n integer) returns uuid language sql immutable strict as $$
  select pg_temp.id(event + 100 + n);
$$;

create function pg_temp.rev(event integer) returns bigint language sql stable as $$
  select schedule_revision from public.tournaments where id = pg_temp.id(event);
$$;

create function pg_temp.request(command text, actor integer default 1) returns jsonb language plpgsql as $$
declare result jsonb;
begin
  perform set_config('private.schedule_revision_markers', '', true);
  perform set_config('request.jwt.claim.sub', pg_temp.id(actor)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(actor), 'role', 'authenticated')::text, true);
  set local role authenticated;
  execute command into result;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('private.schedule_revision_markers', '', true);
  return result;
exception when others then
  return jsonb_build_object('sqlstate', sqlstate, 'message', sqlerrm);
end;
$$;

create temporary table fixture_shape (
  shape text, stage_order integer, team_count integer, config jsonb,
  draw jsonb, entries jsonb, matches jsonb, primary key (shape, stage_order)
);

-- Captured output from generateTournamentSchedule with deterministic draw order,
-- 12 courts and a 2026-08-15 08:00–20:00 window. Compressed IDs/times are expanded below.
-- Each match tuple is [key, round, group, A, B, court, Taipei HH:MM, match no, conditional].
-- BEGIN GENERATOR FIXTURE DATA
insert into fixture_shape values
('gde28', 1, 28, '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":8,"groupMethod":"random","sameUnit":"separate","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":16,"groupAdvanceCounts":[2,2,2,2,2,2,2,2]}', '{"version":1,"kind":"group_double_elim","method":"random","sameUnit":"separate","groupCount":8,"inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8","team-9","team-10","team-11","team-12","team-13","team-14","team-15","team-16","team-17","team-18","team-19","team-20","team-21","team-22","team-23","team-24","team-25","team-26","team-27","team-28"],"groups":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19"],["team-20","team-21","team-22"],["team-23","team-24","team-25"],["team-26","team-27","team-28"]],"bracketOrders":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19"],["team-20","team-21","team-22"],["team-23","team-24","team-25"],["team-26","team-27","team-28"]]}', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4],[5,2,5],[6,2,6],[7,2,7],[8,2,8],[9,3,9],[10,3,10],[11,3,11],[12,3,12],[13,4,13],[14,4,14],[15,4,15],[16,4,16],[17,5,17],[18,5,18],[19,5,19],[20,6,20],[21,6,21],[22,6,22],[23,7,23],[24,7,24],[25,7,25],[26,8,26],[27,8,27],[28,8,28]]', '[["gde:g1:wb:r1:m1",1,1,1,4,1,"08:00",1,false],["gde:g1:wb:r1:m2",1,1,2,3,2,"08:00",2,false],["gde:g1:wb:r2:m1",2,1,null,null,2,"08:35",14,false],["gde:g1:lb:r1:m1",2,1,null,null,1,"08:35",13,false],["gde:g1:lb:r2:m1",3,1,null,null,1,"09:10",25,false],["gde:g2:wb:r1:m1",1,2,5,8,3,"08:00",3,false],["gde:g2:wb:r1:m2",1,2,6,7,4,"08:00",4,false],["gde:g2:wb:r2:m1",2,2,null,null,4,"08:35",16,false],["gde:g2:lb:r1:m1",2,2,null,null,3,"08:35",15,false],["gde:g2:lb:r2:m1",3,2,null,null,2,"09:10",26,false],["gde:g3:wb:r1:m1",1,3,9,12,5,"08:00",5,false],["gde:g3:wb:r1:m2",1,3,10,11,6,"08:00",6,false],["gde:g3:wb:r2:m1",2,3,null,null,6,"08:35",18,false],["gde:g3:lb:r1:m1",2,3,null,null,5,"08:35",17,false],["gde:g3:lb:r2:m1",3,3,null,null,3,"09:10",27,false],["gde:g4:wb:r1:m1",1,4,13,16,7,"08:00",7,false],["gde:g4:wb:r1:m2",1,4,14,15,8,"08:00",8,false],["gde:g4:wb:r2:m1",2,4,null,null,8,"08:35",20,false],["gde:g4:lb:r1:m1",2,4,null,null,7,"08:35",19,false],["gde:g4:lb:r2:m1",3,4,null,null,4,"09:10",28,false],["gde:g5:wb:r1:m1",1,5,17,null,null,null,null,false],["gde:g5:wb:r1:m2",1,5,18,19,9,"08:00",9,false],["gde:g5:wb:r2:m1",2,5,null,null,9,"08:35",21,false],["gde:g5:lb:r1:m1",2,5,null,null,null,null,null,false],["gde:g5:lb:r2:m1",3,5,null,null,5,"09:10",29,false],["gde:g6:wb:r1:m1",1,6,20,null,null,null,null,false],["gde:g6:wb:r1:m2",1,6,21,22,10,"08:00",10,false],["gde:g6:wb:r2:m1",2,6,null,null,10,"08:35",22,false],["gde:g6:lb:r1:m1",2,6,null,null,null,null,null,false],["gde:g6:lb:r2:m1",3,6,null,null,6,"09:10",30,false],["gde:g7:wb:r1:m1",1,7,23,null,null,null,null,false],["gde:g7:wb:r1:m2",1,7,24,25,11,"08:00",11,false],["gde:g7:wb:r2:m1",2,7,null,null,11,"08:35",23,false],["gde:g7:lb:r1:m1",2,7,null,null,null,null,null,false],["gde:g7:lb:r2:m1",3,7,null,null,7,"09:10",31,false],["gde:g8:wb:r1:m1",1,8,26,null,null,null,null,false],["gde:g8:wb:r1:m2",1,8,27,28,12,"08:00",12,false],["gde:g8:wb:r2:m1",2,8,null,null,12,"08:35",24,false],["gde:g8:lb:r1:m1",2,8,null,null,null,null,null,false],["gde:g8:lb:r2:m1",3,8,null,null,8,"09:10",32,false]]'),
('gde28', 2, 28, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', 'null', '[]', '[["se:r1:m1",1,null,null,null,9,"09:45",37,false],["se:r1:m2",1,null,null,null,10,"09:45",38,false],["se:r1:m3",1,null,null,null,11,"09:45",39,false],["se:r1:m4",1,null,null,null,12,"09:45",40,false],["se:r1:m5",1,null,null,null,1,"09:45",33,false],["se:r1:m6",1,null,null,null,2,"09:45",34,false],["se:r1:m7",1,null,null,null,3,"09:45",35,false],["se:r1:m8",1,null,null,null,4,"09:45",36,false],["se:r2:m1",2,null,null,null,5,"10:20",41,false],["se:r2:m2",2,null,null,null,6,"10:20",42,false],["se:r2:m3",2,null,null,null,7,"10:20",43,false],["se:r2:m4",2,null,null,null,8,"10:20",44,false],["se:r3:m1",3,null,null,null,1,"10:55",45,false],["se:r3:m2",3,null,null,null,2,"10:55",46,false],["se:r4:m1",4,null,null,null,3,"11:30",47,false]]'),
('gde29', 1, 29, '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":8,"groupMethod":"random","sameUnit":"separate","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":16,"groupAdvanceCounts":[2,2,2,2,2,2,2,2]}', '{"version":1,"kind":"group_double_elim","method":"random","sameUnit":"separate","groupCount":8,"inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8","team-9","team-10","team-11","team-12","team-13","team-14","team-15","team-16","team-17","team-18","team-19","team-20","team-21","team-22","team-23","team-24","team-25","team-26","team-27","team-28","team-29"],"groups":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19","team-20"],["team-21","team-22","team-23"],["team-24","team-25","team-26"],["team-27","team-28","team-29"]],"bracketOrders":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19","team-20"],["team-21","team-22","team-23"],["team-24","team-25","team-26"],["team-27","team-28","team-29"]]}', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4],[5,2,5],[6,2,6],[7,2,7],[8,2,8],[9,3,9],[10,3,10],[11,3,11],[12,3,12],[13,4,13],[14,4,14],[15,4,15],[16,4,16],[17,5,17],[18,5,18],[19,5,19],[20,5,20],[21,6,21],[22,6,22],[23,6,23],[24,7,24],[25,7,25],[26,7,26],[27,8,27],[28,8,28],[29,8,29]]', '[["gde:g1:wb:r1:m1",1,1,1,4,1,"08:00",1,false],["gde:g1:wb:r1:m2",1,1,2,3,2,"08:00",2,false],["gde:g1:wb:r2:m1",2,1,null,null,3,"09:05",15,false],["gde:g1:lb:r1:m1",2,1,null,null,2,"09:05",14,false],["gde:g1:lb:r2:m1",3,1,null,null,3,"10:10",27,false],["gde:g2:wb:r1:m1",1,2,5,8,3,"08:00",3,false],["gde:g2:wb:r1:m2",1,2,6,7,4,"08:00",4,false],["gde:g2:wb:r2:m1",2,2,null,null,5,"09:05",17,false],["gde:g2:lb:r1:m1",2,2,null,null,4,"09:05",16,false],["gde:g2:lb:r2:m1",3,2,null,null,4,"10:10",28,false],["gde:g3:wb:r1:m1",1,3,9,12,5,"08:00",5,false],["gde:g3:wb:r1:m2",1,3,10,11,6,"08:00",6,false],["gde:g3:wb:r2:m1",2,3,null,null,7,"09:05",19,false],["gde:g3:lb:r1:m1",2,3,null,null,6,"09:05",18,false],["gde:g3:lb:r2:m1",3,3,null,null,5,"10:10",29,false],["gde:g4:wb:r1:m1",1,4,13,16,7,"08:00",7,false],["gde:g4:wb:r1:m2",1,4,14,15,8,"08:00",8,false],["gde:g4:wb:r2:m1",2,4,null,null,9,"09:05",21,false],["gde:g4:lb:r1:m1",2,4,null,null,8,"09:05",20,false],["gde:g4:lb:r2:m1",3,4,null,null,6,"10:10",30,false],["gde:g5:wb:r1:m1",1,5,17,20,9,"08:00",9,false],["gde:g5:wb:r1:m2",1,5,18,19,10,"08:00",10,false],["gde:g5:wb:r2:m1",2,5,null,null,11,"09:05",23,false],["gde:g5:lb:r1:m1",2,5,null,null,10,"09:05",22,false],["gde:g5:lb:r2:m1",3,5,null,null,7,"10:10",31,false],["gde:g6:wb:r1:m1",1,6,21,null,null,null,null,false],["gde:g6:wb:r1:m2",1,6,22,23,11,"08:00",11,false],["gde:g6:wb:r2:m1",2,6,null,null,12,"09:05",24,false],["gde:g6:lb:r1:m1",2,6,null,null,null,null,null,false],["gde:g6:lb:r2:m1",3,6,null,null,8,"10:10",32,false],["gde:g7:wb:r1:m1",1,7,24,null,null,null,null,false],["gde:g7:wb:r1:m2",1,7,25,26,12,"08:00",12,false],["gde:g7:wb:r2:m1",2,7,null,null,1,"09:10",25,false],["gde:g7:lb:r1:m1",2,7,null,null,null,null,null,false],["gde:g7:lb:r2:m1",3,7,null,null,9,"10:10",33,false],["gde:g8:wb:r1:m1",1,8,27,null,null,null,null,false],["gde:g8:wb:r1:m2",1,8,28,29,1,"08:35",13,false],["gde:g8:wb:r2:m1",2,8,null,null,2,"09:40",26,false],["gde:g8:lb:r1:m1",2,8,null,null,null,null,null,false],["gde:g8:lb:r2:m1",3,8,null,null,10,"10:15",34,false]]'),
('gde29', 2, 29, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', 'null', '[]', '[["se:r1:m1",1,null,null,null,11,"10:50",41,false],["se:r1:m2",1,null,null,null,12,"10:50",42,false],["se:r1:m3",1,null,null,null,1,"10:50",35,false],["se:r1:m4",1,null,null,null,2,"10:50",36,false],["se:r1:m5",1,null,null,null,3,"10:50",37,false],["se:r1:m6",1,null,null,null,4,"10:50",38,false],["se:r1:m7",1,null,null,null,5,"10:50",39,false],["se:r1:m8",1,null,null,null,6,"10:50",40,false],["se:r2:m1",2,null,null,null,7,"11:25",43,false],["se:r2:m2",2,null,null,null,8,"11:25",44,false],["se:r2:m3",2,null,null,null,9,"11:25",45,false],["se:r2:m4",2,null,null,null,10,"11:25",46,false],["se:r3:m1",3,null,null,null,1,"12:00",47,false],["se:r3:m2",3,null,null,null,2,"12:00",48,false],["se:r4:m1",4,null,null,null,3,"12:35",49,false]]'),
('gde27', 1, 27, '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":8,"groupMethod":"random","sameUnit":"separate","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":16,"groupAdvanceCounts":[2,2,2,2,2,2,2,2]}', '{"version":1,"kind":"group_double_elim","method":"random","sameUnit":"separate","groupCount":8,"inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8","team-9","team-10","team-11","team-12","team-13","team-14","team-15","team-16","team-17","team-18","team-19","team-20","team-21","team-22","team-23","team-24","team-25","team-26","team-27"],"groups":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15"],["team-16","team-17","team-18"],["team-19","team-20","team-21"],["team-22","team-23","team-24"],["team-25","team-26","team-27"]],"bracketOrders":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15"],["team-16","team-17","team-18"],["team-19","team-20","team-21"],["team-22","team-23","team-24"],["team-25","team-26","team-27"]]}', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4],[5,2,5],[6,2,6],[7,2,7],[8,2,8],[9,3,9],[10,3,10],[11,3,11],[12,3,12],[13,4,13],[14,4,14],[15,4,15],[16,5,16],[17,5,17],[18,5,18],[19,6,19],[20,6,20],[21,6,21],[22,7,22],[23,7,23],[24,7,24],[25,8,25],[26,8,26],[27,8,27]]', '[["gde:g1:wb:r1:m1",1,1,1,4,1,"08:00",1,false],["gde:g1:wb:r1:m2",1,1,2,3,2,"08:00",2,false],["gde:g1:wb:r2:m1",2,1,null,null,1,"08:35",12,false],["gde:g1:lb:r1:m1",2,1,null,null,12,"08:35",22,false],["gde:g1:lb:r2:m1",3,1,null,null,11,"09:10",30,false],["gde:g2:wb:r1:m1",1,2,5,8,3,"08:00",3,false],["gde:g2:wb:r1:m2",1,2,6,7,4,"08:00",4,false],["gde:g2:wb:r2:m1",2,2,null,null,3,"08:35",14,false],["gde:g2:lb:r1:m1",2,2,null,null,2,"08:35",13,false],["gde:g2:lb:r2:m1",3,2,null,null,1,"09:10",23,false],["gde:g3:wb:r1:m1",1,3,9,12,5,"08:00",5,false],["gde:g3:wb:r1:m2",1,3,10,11,6,"08:00",6,false],["gde:g3:wb:r2:m1",2,3,null,null,5,"08:35",16,false],["gde:g3:lb:r1:m1",2,3,null,null,4,"08:35",15,false],["gde:g3:lb:r2:m1",3,3,null,null,2,"09:10",24,false],["gde:g4:wb:r1:m1",1,4,13,null,null,null,null,false],["gde:g4:wb:r1:m2",1,4,14,15,7,"08:00",7,false],["gde:g4:wb:r2:m1",2,4,null,null,6,"08:35",17,false],["gde:g4:lb:r1:m1",2,4,null,null,null,null,null,false],["gde:g4:lb:r2:m1",3,4,null,null,3,"09:10",25,false],["gde:g5:wb:r1:m1",1,5,16,null,null,null,null,false],["gde:g5:wb:r1:m2",1,5,17,18,8,"08:00",8,false],["gde:g5:wb:r2:m1",2,5,null,null,7,"08:35",18,false],["gde:g5:lb:r1:m1",2,5,null,null,null,null,null,false],["gde:g5:lb:r2:m1",3,5,null,null,4,"09:10",26,false],["gde:g6:wb:r1:m1",1,6,19,null,null,null,null,false],["gde:g6:wb:r1:m2",1,6,20,21,9,"08:00",9,false],["gde:g6:wb:r2:m1",2,6,null,null,8,"08:35",19,false],["gde:g6:lb:r1:m1",2,6,null,null,null,null,null,false],["gde:g6:lb:r2:m1",3,6,null,null,5,"09:10",27,false],["gde:g7:wb:r1:m1",1,7,22,null,null,null,null,false],["gde:g7:wb:r1:m2",1,7,23,24,10,"08:00",10,false],["gde:g7:wb:r2:m1",2,7,null,null,9,"08:35",20,false],["gde:g7:lb:r1:m1",2,7,null,null,null,null,null,false],["gde:g7:lb:r2:m1",3,7,null,null,6,"09:10",28,false],["gde:g8:wb:r1:m1",1,8,25,null,null,null,null,false],["gde:g8:wb:r1:m2",1,8,26,27,11,"08:00",11,false],["gde:g8:wb:r2:m1",2,8,null,null,10,"08:35",21,false],["gde:g8:lb:r1:m1",2,8,null,null,null,null,null,false],["gde:g8:lb:r2:m1",3,8,null,null,7,"09:10",29,false]]'),
('gde27', 2, 27, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', 'null', '[]', '[["se:r1:m1",1,null,null,null,8,"09:45",35,false],["se:r1:m2",1,null,null,null,9,"09:45",36,false],["se:r1:m3",1,null,null,null,10,"09:45",37,false],["se:r1:m4",1,null,null,null,12,"09:45",38,false],["se:r1:m5",1,null,null,null,1,"09:45",31,false],["se:r1:m6",1,null,null,null,2,"09:45",32,false],["se:r1:m7",1,null,null,null,3,"09:45",33,false],["se:r1:m8",1,null,null,null,4,"09:45",34,false],["se:r2:m1",2,null,null,null,5,"10:20",39,false],["se:r2:m2",2,null,null,null,6,"10:20",40,false],["se:r2:m3",2,null,null,null,7,"10:20",41,false],["se:r2:m4",2,null,null,null,11,"10:20",42,false],["se:r3:m1",3,null,null,null,1,"10:55",43,false],["se:r3:m2",3,null,null,null,2,"10:55",44,false],["se:r4:m1",4,null,null,null,3,"11:30",45,false]]'),
('gde28Pinned', 1, 28, '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":8,"groupMethod":"random","sameUnit":"separate","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":16,"groupAdvanceCounts":[2,2,2,2,2,2,2,2]}', '{"version":1,"kind":"group_double_elim","method":"random","sameUnit":"separate","groupCount":8,"inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8","team-9","team-10","team-11","team-12","team-13","team-14","team-15","team-16","team-17","team-18","team-19","team-20","team-21","team-22","team-23","team-24","team-25","team-26","team-27","team-28"],"groups":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19"],["team-20","team-21","team-22"],["team-23","team-24","team-25"],["team-26","team-27","team-28"]],"bracketOrders":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19"],["team-20","team-21","team-22"],["team-23","team-24","team-25"],["team-26","team-27","team-28"]]}', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4],[5,2,5],[6,2,6],[7,2,7],[8,2,8],[9,3,9],[10,3,10],[11,3,11],[12,3,12],[13,4,13],[14,4,14],[15,4,15],[16,4,16],[17,5,17],[18,5,18],[19,5,19],[20,6,20],[21,6,21],[22,6,22],[23,7,23],[24,7,24],[25,7,25],[26,8,26],[27,8,27],[28,8,28]]', '[["gde:g1:wb:r1:m1",1,1,1,4,1,"08:00",1,false],["gde:g1:wb:r1:m2",1,1,2,3,2,"08:00",2,false],["gde:g1:wb:r2:m1",2,1,null,null,2,"08:35",14,false],["gde:g1:lb:r1:m1",2,1,null,null,1,"08:35",13,false],["gde:g1:lb:r2:m1",3,1,null,null,1,"11:00",25,false],["gde:g2:wb:r1:m1",1,2,5,8,3,"08:00",3,false],["gde:g2:wb:r1:m2",1,2,6,7,4,"08:00",4,false],["gde:g2:wb:r2:m1",2,2,null,null,4,"08:35",16,false],["gde:g2:lb:r1:m1",2,2,null,null,3,"08:35",15,false],["gde:g2:lb:r2:m1",3,2,null,null,2,"11:00",26,false],["gde:g3:wb:r1:m1",1,3,9,12,5,"08:00",5,false],["gde:g3:wb:r1:m2",1,3,10,11,6,"08:00",6,false],["gde:g3:wb:r2:m1",2,3,null,null,6,"08:35",18,false],["gde:g3:lb:r1:m1",2,3,null,null,5,"08:35",17,false],["gde:g3:lb:r2:m1",3,3,null,null,3,"11:00",27,false],["gde:g4:wb:r1:m1",1,4,13,16,7,"08:00",7,false],["gde:g4:wb:r1:m2",1,4,14,15,8,"08:00",8,false],["gde:g4:wb:r2:m1",2,4,null,null,8,"08:35",20,false],["gde:g4:lb:r1:m1",2,4,null,null,7,"08:35",19,false],["gde:g4:lb:r2:m1",3,4,null,null,4,"11:00",28,false],["gde:g5:wb:r1:m1",1,5,17,null,null,null,null,false],["gde:g5:wb:r1:m2",1,5,18,19,9,"08:00",9,false],["gde:g5:wb:r2:m1",2,5,null,null,9,"08:35",21,false],["gde:g5:lb:r1:m1",2,5,null,null,null,null,null,false],["gde:g5:lb:r2:m1",3,5,null,null,5,"11:00",29,false],["gde:g6:wb:r1:m1",1,6,20,null,null,null,null,false],["gde:g6:wb:r1:m2",1,6,21,22,10,"08:00",10,false],["gde:g6:wb:r2:m1",2,6,null,null,12,"10:30",24,false],["gde:g6:lb:r1:m1",2,6,null,null,null,null,null,false],["gde:g6:lb:r2:m1",3,6,null,null,6,"11:05",32,false],["gde:g7:wb:r1:m1",1,7,23,null,null,null,null,false],["gde:g7:wb:r1:m2",1,7,24,25,11,"08:00",11,false],["gde:g7:wb:r2:m1",2,7,null,null,10,"08:35",22,false],["gde:g7:lb:r1:m1",2,7,null,null,null,null,null,false],["gde:g7:lb:r2:m1",3,7,null,null,7,"11:00",30,false],["gde:g8:wb:r1:m1",1,8,26,null,null,null,null,false],["gde:g8:wb:r1:m2",1,8,27,28,12,"08:00",12,false],["gde:g8:wb:r2:m1",2,8,null,null,11,"08:35",23,false],["gde:g8:lb:r1:m1",2,8,null,null,null,null,null,false],["gde:g8:lb:r2:m1",3,8,null,null,8,"11:00",31,false]]'),
('gde28Pinned', 2, 28, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', 'null', '[]', '[["se:r1:m1",1,null,null,null,9,"11:40",37,false],["se:r1:m2",1,null,null,null,10,"11:40",38,false],["se:r1:m3",1,null,null,null,11,"11:40",39,false],["se:r1:m4",1,null,null,null,12,"11:40",40,false],["se:r1:m5",1,null,null,null,1,"11:40",33,false],["se:r1:m6",1,null,null,null,2,"11:40",34,false],["se:r1:m7",1,null,null,null,3,"11:40",35,false],["se:r1:m8",1,null,null,null,4,"11:40",36,false],["se:r2:m1",2,null,null,null,5,"12:15",41,false],["se:r2:m2",2,null,null,null,7,"12:15",43,false],["se:r2:m3",2,null,null,null,8,"12:15",44,false],["se:r2:m4",2,null,null,null,6,"12:15",42,false],["se:r3:m1",3,null,null,null,1,"12:50",45,false],["se:r3:m2",3,null,null,null,2,"12:50",46,false],["se:r4:m1",4,null,null,null,3,"13:25",47,false]]'),
('gde29Pinned', 1, 29, '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":8,"groupMethod":"random","sameUnit":"separate","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":16,"groupAdvanceCounts":[2,2,2,2,2,2,2,2]}', '{"version":1,"kind":"group_double_elim","method":"random","sameUnit":"separate","groupCount":8,"inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8","team-9","team-10","team-11","team-12","team-13","team-14","team-15","team-16","team-17","team-18","team-19","team-20","team-21","team-22","team-23","team-24","team-25","team-26","team-27","team-28","team-29"],"groups":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19","team-20"],["team-21","team-22","team-23"],["team-24","team-25","team-26"],["team-27","team-28","team-29"]],"bracketOrders":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"],["team-9","team-10","team-11","team-12"],["team-13","team-14","team-15","team-16"],["team-17","team-18","team-19","team-20"],["team-21","team-22","team-23"],["team-24","team-25","team-26"],["team-27","team-28","team-29"]]}', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4],[5,2,5],[6,2,6],[7,2,7],[8,2,8],[9,3,9],[10,3,10],[11,3,11],[12,3,12],[13,4,13],[14,4,14],[15,4,15],[16,4,16],[17,5,17],[18,5,18],[19,5,19],[20,5,20],[21,6,21],[22,6,22],[23,6,23],[24,7,24],[25,7,25],[26,7,26],[27,8,27],[28,8,28],[29,8,29]]', '[["gde:g1:wb:r1:m1",1,1,1,4,1,"08:00",1,false],["gde:g1:wb:r1:m2",1,1,2,3,2,"08:00",2,false],["gde:g1:wb:r2:m1",2,1,null,null,3,"09:05",15,false],["gde:g1:lb:r1:m1",2,1,null,null,2,"09:05",14,false],["gde:g1:lb:r2:m1",3,1,null,null,2,"11:00",27,false],["gde:g2:wb:r1:m1",1,2,5,8,3,"08:00",3,false],["gde:g2:wb:r1:m2",1,2,6,7,4,"08:00",4,false],["gde:g2:wb:r2:m1",2,2,null,null,5,"09:05",17,false],["gde:g2:lb:r1:m1",2,2,null,null,4,"09:05",16,false],["gde:g2:lb:r2:m1",3,2,null,null,3,"11:00",28,false],["gde:g3:wb:r1:m1",1,3,9,12,5,"08:00",5,false],["gde:g3:wb:r1:m2",1,3,10,11,6,"08:00",6,false],["gde:g3:wb:r2:m1",2,3,null,null,7,"09:05",19,false],["gde:g3:lb:r1:m1",2,3,null,null,6,"09:05",18,false],["gde:g3:lb:r2:m1",3,3,null,null,4,"11:00",29,false],["gde:g4:wb:r1:m1",1,4,13,16,7,"08:00",7,false],["gde:g4:wb:r1:m2",1,4,14,15,8,"08:00",8,false],["gde:g4:wb:r2:m1",2,4,null,null,9,"09:05",21,false],["gde:g4:lb:r1:m1",2,4,null,null,8,"09:05",20,false],["gde:g4:lb:r2:m1",3,4,null,null,5,"11:00",30,false],["gde:g5:wb:r1:m1",1,5,17,20,9,"08:00",9,false],["gde:g5:wb:r1:m2",1,5,18,19,10,"08:00",10,false],["gde:g5:wb:r2:m1",2,5,null,null,11,"09:05",23,false],["gde:g5:lb:r1:m1",2,5,null,null,10,"09:05",22,false],["gde:g5:lb:r2:m1",3,5,null,null,6,"11:00",31,false],["gde:g6:wb:r1:m1",1,6,21,null,null,null,null,false],["gde:g6:wb:r1:m2",1,6,22,23,11,"08:00",11,false],["gde:g6:wb:r2:m1",2,6,null,null,12,"10:30",26,false],["gde:g6:lb:r1:m1",2,6,null,null,null,null,null,false],["gde:g6:lb:r2:m1",3,6,null,null,7,"11:05",34,false],["gde:g7:wb:r1:m1",1,7,24,null,null,null,null,false],["gde:g7:wb:r1:m2",1,7,25,26,12,"08:00",12,false],["gde:g7:wb:r2:m1",2,7,null,null,12,"09:05",24,false],["gde:g7:lb:r1:m1",2,7,null,null,null,null,null,false],["gde:g7:lb:r2:m1",3,7,null,null,8,"11:00",32,false],["gde:g8:wb:r1:m1",1,8,27,null,null,null,null,false],["gde:g8:wb:r1:m2",1,8,28,29,1,"08:35",13,false],["gde:g8:wb:r2:m1",2,8,null,null,1,"09:10",25,false],["gde:g8:lb:r1:m1",2,8,null,null,null,null,null,false],["gde:g8:lb:r2:m1",3,8,null,null,9,"11:00",33,false]]'),
('gde29Pinned', 2, 29, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', 'null', '[]', '[["se:r1:m1",1,null,null,null,10,"11:40",40,false],["se:r1:m2",1,null,null,null,11,"11:40",41,false],["se:r1:m3",1,null,null,null,1,"11:40",35,false],["se:r1:m4",1,null,null,null,12,"11:40",42,false],["se:r1:m5",1,null,null,null,2,"11:40",36,false],["se:r1:m6",1,null,null,null,3,"11:40",37,false],["se:r1:m7",1,null,null,null,4,"11:40",38,false],["se:r1:m8",1,null,null,null,5,"11:40",39,false],["se:r2:m1",2,null,null,null,6,"12:15",43,false],["se:r2:m2",2,null,null,null,8,"12:15",45,false],["se:r2:m3",2,null,null,null,9,"12:15",46,false],["se:r2:m4",2,null,null,null,7,"12:15",44,false],["se:r3:m1",3,null,null,null,1,"12:50",47,false],["se:r3:m2",3,null,null,null,2,"12:50",48,false],["se:r4:m1",4,null,null,null,3,"13:25",49,false]]'),
('gde9', 1, 9, '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":2,"groupMethod":"random","sameUnit":"separate","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":4,"groupAdvanceCounts":[2,2]}', '{"version":1,"kind":"group_double_elim","method":"random","sameUnit":"separate","groupCount":2,"inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8","team-9"],"groups":[["team-1","team-2","team-3","team-4","team-5"],["team-6","team-7","team-8","team-9"]],"bracketOrders":[["team-1","team-2","team-3","team-4","team-5"],["team-6","team-7","team-8","team-9"]]}', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4],[5,1,5],[6,2,6],[7,2,7],[8,2,8],[9,2,9]]', '[["gde:g1:wb:r1:m1",1,1,1,null,null,null,null,false],["gde:g1:wb:r1:m2",1,1,4,5,1,"08:00",1,false],["gde:g1:wb:r1:m3",1,1,2,null,null,null,null,false],["gde:g1:wb:r1:m4",1,1,3,null,null,null,null,false],["gde:g1:wb:r2:m1",2,1,null,null,4,"08:35",5,false],["gde:g1:wb:r2:m2",2,1,null,null,5,"08:30",4,false],["gde:g1:wb:r3:m1",3,1,null,null,9,"09:10",9,false],["gde:g1:lb:r1:m1",2,1,null,null,null,null,null,false],["gde:g1:lb:r2:m1",3,1,null,null,8,"09:05",8,false],["gde:g1:lb:r2:m2",3,1,null,null,null,null,null,false],["gde:g1:lb:r3:m1",4,1,null,null,11,"09:40",11,false],["gde:g1:lb:r4:m1",5,1,null,null,12,"10:15",12,false],["gde:g2:wb:r1:m1",1,2,6,9,2,"08:00",2,false],["gde:g2:wb:r1:m2",1,2,7,8,3,"08:00",3,false],["gde:g2:wb:r2:m1",2,2,null,null,7,"08:35",7,false],["gde:g2:lb:r1:m1",2,2,null,null,6,"08:35",6,false],["gde:g2:lb:r2:m1",3,2,null,null,10,"09:10",10,false]]'),
('gde9', 2, 9, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', 'null', '[]', '[["se:r1:m1",1,null,null,null,1,"10:50",13,false],["se:r1:m2",1,null,null,null,2,"10:50",14,false],["se:r2:m1",2,null,null,null,3,"11:25",15,false]]'),
('gde8', 1, 8, '{"format":"group_double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":2,"groupMethod":"random","sameUnit":"separate","placementRule":"band","placementScope":2,"tieMode":"playoff","advanceCount":4,"groupAdvanceCounts":[2,2]}', '{"version":1,"kind":"group_double_elim","method":"random","sameUnit":"separate","groupCount":2,"inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8"],"groups":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"]],"bracketOrders":[["team-1","team-2","team-3","team-4"],["team-5","team-6","team-7","team-8"]]}', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4],[5,2,5],[6,2,6],[7,2,7],[8,2,8]]', '[["gde:g1:wb:r1:m1",1,1,1,4,1,"08:00",1,false],["gde:g1:wb:r1:m2",1,1,2,3,2,"08:00",2,false],["gde:g1:wb:r2:m1",2,1,null,null,6,"08:35",6,false],["gde:g1:lb:r1:m1",2,1,null,null,5,"08:35",5,false],["gde:g1:lb:r2:m1",3,1,null,null,9,"09:10",9,false],["gde:g2:wb:r1:m1",1,2,5,8,3,"08:00",3,false],["gde:g2:wb:r1:m2",1,2,6,7,4,"08:00",4,false],["gde:g2:wb:r2:m1",2,2,null,null,8,"08:35",8,false],["gde:g2:lb:r1:m1",2,2,null,null,7,"08:35",7,false],["gde:g2:lb:r2:m1",3,2,null,null,10,"09:10",10,false]]'),
('gde8', 2, 8, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', 'null', '[]', '[["se:r1:m1",1,null,null,null,11,"09:45",11,false],["se:r1:m2",1,null,null,null,12,"09:45",12,false],["se:r2:m1",2,null,null,null,1,"10:20",13,false]]'),
('se5', 1, 5, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', '{"version":1,"kind":"bracket","inputTeamIds":["team-1","team-2","team-3","team-4","team-5"],"order":["team-1","team-2","team-3","team-4","team-5"]}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4],[5,null,5]]', '[["se:r1:m1",1,null,1,null,null,null,null,false],["se:r1:m2",1,null,4,5,1,"08:00",1,false],["se:r1:m3",1,null,2,null,null,null,null,false],["se:r1:m4",1,null,3,null,null,null,null,false],["se:r2:m1",2,null,null,null,2,"08:35",3,false],["se:r2:m2",2,null,null,null,3,"08:30",2,false],["se:r3:m1",3,null,null,null,4,"09:10",4,false]]'),
('se5swapped', 1, 5, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', '{"version":1,"kind":"bracket","inputTeamIds":["team-1","team-2","team-3","team-4","team-5"],"order":["team-2","team-1","team-3","team-4","team-5"],"adjusted":true}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4],[5,null,5]]', '[["se:r1:m1",1,null,2,null,null,null,null,false],["se:r1:m2",1,null,4,5,1,"08:00",1,false],["se:r1:m3",1,null,1,null,null,null,null,false],["se:r1:m4",1,null,3,null,null,null,null,false],["se:r2:m1",2,null,null,null,2,"08:35",3,false],["se:r2:m2",2,null,null,null,3,"08:30",2,false],["se:r3:m1",3,null,null,null,4,"09:10",4,false]]'),
('se4', 1, 4, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', '{"version":1,"kind":"bracket","inputTeamIds":["team-1","team-2","team-3","team-4"],"order":["team-1","team-2","team-3","team-4"]}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4]]', '[["se:r1:m1",1,null,1,4,1,"08:00",1,false],["se:r1:m2",1,null,2,3,2,"08:00",2,false],["se:r2:m1",2,null,null,null,3,"08:35",3,false]]'),
('de5', 1, 5, '{"format":"double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"grandFinal":"none","placementRule":"band","placementScope":2}', '{"version":1,"kind":"bracket","inputTeamIds":["team-1","team-2","team-3","team-4","team-5"],"order":["team-1","team-2","team-3","team-4","team-5"]}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4],[5,null,5]]', '[["de:wb:r1:m1",1,null,1,null,null,null,null,false],["de:wb:r1:m2",1,null,4,5,1,"08:00",1,false],["de:wb:r1:m3",1,null,2,null,null,null,null,false],["de:wb:r1:m4",1,null,3,null,null,null,null,false],["de:wb:r2:m1",2,null,null,null,2,"08:35",3,false],["de:wb:r2:m2",2,null,null,null,3,"08:30",2,false],["de:wb:r3:m1",3,null,null,null,5,"09:10",5,false],["de:lb:r1:m1",2,null,null,null,null,null,null,false],["de:lb:r2:m1",3,null,null,null,4,"09:05",4,false],["de:lb:r2:m2",3,null,null,null,null,null,null,false],["de:lb:r3:m1",4,null,null,null,6,"09:40",6,false],["de:lb:r4:m1",5,null,null,null,7,"10:15",7,false]]'),
('se6plain', 1, 6, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5}}', '{"version":1,"kind":"bracket","inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6"],"order":["team-1","team-2","team-3","team-4","team-5","team-6"]}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4],[5,null,5],[6,null,6]]', '[["se:r1:m1",1,null,1,null,null,null,null,false],["se:r1:m2",1,null,4,5,1,"08:00",1,false],["se:r1:m3",1,null,2,null,null,null,null,false],["se:r1:m4",1,null,3,6,2,"08:00",2,false],["se:r2:m1",2,null,null,null,3,"08:35",3,false],["se:r2:m2",2,null,null,null,4,"08:35",4,false],["se:r3:m1",3,null,null,null,5,"09:10",5,false]]'),
('se6', 1, 6, '{"format":"single_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"placementScope":4,"tieMode":"playoff"}', '{"version":1,"kind":"bracket","inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6"],"order":["team-1","team-2","team-3","team-4","team-5","team-6"]}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4],[5,null,5],[6,null,6]]', '[["se:r1:m1",1,null,1,null,null,null,null,false],["se:r1:m2",1,null,4,5,1,"08:00",1,false],["se:r1:m3",1,null,2,null,null,null,null,false],["se:r1:m4",1,null,3,6,2,"08:00",2,false],["se:r2:m1",2,null,null,null,3,"08:35",3,false],["se:r2:m2",2,null,null,null,4,"08:35",4,false],["se:r3:m1",3,null,null,null,6,"09:10",6,false],["pl:p3-4",3,null,null,null,5,"09:10",5,false]]'),
('de8band', 1, 8, '{"format":"double_elim","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"grandFinal":"none","placementRule":"band","placementScope":8,"tieMode":"playoff"}', '{"version":1,"kind":"bracket","inputTeamIds":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8"],"order":["team-1","team-2","team-3","team-4","team-5","team-6","team-7","team-8"]}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4],[5,null,5],[6,null,6],[7,null,7],[8,null,8]]', '[["de:wb:r1:m1",1,null,1,8,1,"08:00",1,false],["de:wb:r1:m2",1,null,4,5,2,"08:00",2,false],["de:wb:r1:m3",1,null,2,7,3,"08:00",3,false],["de:wb:r1:m4",1,null,3,6,4,"08:00",4,false],["de:wb:r2:m1",2,null,null,null,7,"08:35",7,false],["de:wb:r2:m2",2,null,null,null,8,"08:35",8,false],["de:wb:r3:m1",3,null,null,null,11,"09:10",11,false],["de:lb:r1:m1",2,null,null,null,5,"08:35",5,false],["de:lb:r1:m2",2,null,null,null,6,"08:35",6,false],["de:lb:r2:m1",3,null,null,null,9,"09:10",9,false],["de:lb:r2:m2",3,null,null,null,10,"09:10",10,false],["de:lb:r3:m1",4,null,null,null,1,"09:45",13,false],["de:lb:r4:m1",5,null,null,null,3,"10:20",15,false],["pl:de:p5-6",4,null,null,null,2,"09:45",14,false],["pl:de:p7-8",3,null,null,null,12,"09:10",12,false]]'),
('rr4', 1, 4, '{"format":"round_robin","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"groupCount":1}', 'null', '[[1,1,1],[2,1,2],[3,1,3],[4,1,4]]', '[["rr:g1:r1:m1",1,1,1,4,1,"08:00",1,false],["rr:g1:r1:m2",1,1,2,3,2,"08:00",2,false],["rr:g1:r2:m1",2,1,1,3,3,"08:35",3,false],["rr:g1:r2:m2",2,1,4,2,4,"08:35",4,false],["rr:g1:r3:m1",3,1,1,2,5,"09:10",5,false],["rr:g1:r3:m2",3,1,3,4,6,"09:10",6,false]]'),
('swiss5', 1, 5, '{"format":"swiss","pointsToWin":13,"time":{"mode":"timed","minutes":30,"bufferMinutes":5},"roundCount":2,"pairingRule":"avoid-v1"}', '{"version":1,"kind":"swiss","inputTeamIds":["team-1","team-2","team-3","team-4","team-5"],"order":["team-1","team-2","team-3","team-4","team-5"]}', '[[1,null,1],[2,null,2],[3,null,3],[4,null,4],[5,null,5]]', '[["swiss:r1:m1",1,null,1,3,1,"08:00",1,false],["swiss:r1:m2",1,null,2,4,2,"08:00",2,false],["swiss:r1:m3",1,null,5,null,null,null,null,false],["swiss:r2:m1",2,null,null,null,3,"08:35",3,false],["swiss:r2:m2",2,null,null,null,4,"08:35",4,false]]');
-- END GENERATOR FIXTURE DATA

create function pg_temp.snapshot(event integer, draw jsonb) returns jsonb language sql stable strict as $$
  select (select string_agg(
    case when part[1] ~ '^"team-[0-9]+"$'
      then to_jsonb(pg_temp.team(event, substring(part[1], '[0-9]+')::integer))::text
      else part[1] end, '' order by pos)
  from regexp_matches(draw::text, '"team-[0-9]+"|.', 'g') with ordinality as parts(part,pos))::jsonb;
$$;

create function pg_temp.payload(event integer, fixture text)
returns jsonb language sql stable as $$
  select jsonb_build_object('version', 1, 'division_ids', jsonb_build_array(pg_temp.id(event+1)),
    'renumber', '[]'::jsonb, 'stages', jsonb_agg(jsonb_build_object(
      'stage_id', pg_temp.id(event+1+stage_order),
      'replace_entries', jsonb_array_length(entries)>0,
      'entries', coalesce((select jsonb_agg(jsonb_build_object(
        'team_id', pg_temp.team(event,(e->>0)::integer), 'group_no', e->1, 'seed_in_stage', e->2))
        from jsonb_array_elements(entries) e), '[]'::jsonb),
      'matches', (select jsonb_agg(jsonb_build_object(
        'match_key', r->0, 'round_no', r->1, 'group_no', r->2,
        'team_a_id', pg_temp.team(event,(r->>3)::integer), 'team_b_id', pg_temp.team(event,(r->>4)::integer),
        'court_no', r->5, 'scheduled_at', ('2026-08-15T'||(r->>6)||':00+08:00'),
        'match_no', r->7,
        'exact_time', true, 'conditional', r->8) order by pos)
        from jsonb_array_elements(matches) with ordinality as rows(r,pos)))
      || case when draw = 'null'::jsonb then '{}'::jsonb
              else jsonb_build_object('draw_snapshot',pg_temp.snapshot(event,draw)) end
      order by stage_order))
  from fixture_shape where shape=fixture;
$$;

create function pg_temp.make(event integer, fixture text) returns void language plpgsql as $$
begin
  insert into public.tournaments(id,owner_id,name,public_slug)
  values (pg_temp.id(event),pg_temp.id(1),'Fixture '||event,'fix-614-'||event);
  insert into public.divisions(id,tournament_id,name,division_order)
  values (pg_temp.id(event+1),pg_temp.id(event),'Division',1);
  insert into public.stages(id,tournament_id,division_id,stage_order,name,format,config)
  select pg_temp.id(event+1+stage_order),pg_temp.id(event),pg_temp.id(event+1),stage_order,
    case stage_order when 1 then 'Opening' else 'Finals' end,(config->>'format')::public.stage_format,config
  from fixture_shape where shape=fixture;
  insert into public.event_days(id,tournament_id,day_date,day_order,start_minute,end_minute)
  values (pg_temp.id(event+10),pg_temp.id(event),'2026-08-15',1,480,1200);
  insert into public.division_days(tournament_id,division_id,event_day_id)
  values (pg_temp.id(event),pg_temp.id(event+1),pg_temp.id(event+10));
  insert into public.courts(id,tournament_id,court_no)
  select pg_temp.id(event+20+n),pg_temp.id(event),n from generate_series(1,12) n;
  insert into public.division_courts(tournament_id,division_id,court_id,court_no)
  select pg_temp.id(event),pg_temp.id(event+1),pg_temp.id(event+20+n),n from generate_series(1,12) n;
  insert into public.teams(id,tournament_id,division_id,name,team_no)
  select pg_temp.team(event,n),pg_temp.id(event),pg_temp.id(event+1),'Team '||n,n
  from generate_series(1,(select team_count from fixture_shape where shape=fixture and stage_order=1)) n;
end;
$$;

create function pg_temp.persist(event integer, payload jsonb, revision bigint default null, actor integer default 1)
returns jsonb language sql as $$
  select pg_temp.request(format('select public.persist_division_schedules_v2(%L,%s,%L)',
    pg_temp.id(event),coalesce(revision,pg_temp.rev(event)),payload),actor);
$$;

create function pg_temp.opening(key text) returns boolean language sql immutable as $$
  select key ~ '^(se|de:wb|gde:g[1-9][0-9]*:wb):r1:m[1-9][0-9]*$';
$$;

create function pg_temp.plan(event integer) returns jsonb language sql as $$
  select private.atomic_score_stage_plan_v1(pg_temp.id(event+2),null,null,null,null,null,'{}'::jsonb,true);
$$;

-- Each prefilled scenario writes the identical old rows, draw and entries
-- directly. No version of the schedule RPC creates this state.
create function pg_temp.put(event integer, fixture text, supplement jsonb default '{}'::jsonb)
returns void language plpgsql as $$
declare payload jsonb := pg_temp.payload(event,fixture);
begin
  insert into public.stage_draws(tournament_id,division_id,stage_id,version,snapshot,created_by)
  select pg_temp.id(event),pg_temp.id(event+1),(s->>'stage_id')::uuid,1,s->'draw_snapshot',pg_temp.id(1)
  from jsonb_array_elements(payload->'stages') s where s ? 'draw_snapshot';
  insert into public.stage_entries(tournament_id,division_id,stage_id,team_id,group_no,seed_in_stage)
  select pg_temp.id(event),pg_temp.id(event+1),(s->>'stage_id')::uuid,e.team_id,e.group_no,e.seed_in_stage
  from jsonb_array_elements(payload->'stages') s
  cross join lateral jsonb_to_recordset(s->'entries') e(team_id uuid,group_no integer,seed_in_stage integer);
  insert into public.matches(tournament_id,division_id,stage_id,match_key,round_no,group_no,
    team_a_id,team_b_id,court_no,scheduled_at,exact_time,conditional,match_no,generated_court_no,generated_scheduled_at)
  select pg_temp.id(event),pg_temp.id(event+1),(s->>'stage_id')::uuid,r.match_key,r.round_no,r.group_no,
    coalesce(r.team_a_id, pg_temp.team(event,(supplement#>>array[r.match_key,'0'])::integer)),
    coalesce(r.team_b_id, pg_temp.team(event,(supplement#>>array[r.match_key,'1'])::integer)),
    r.court_no,r.scheduled_at,r.exact_time,r.conditional,r.match_no,r.court_no,r.scheduled_at
  from jsonb_array_elements(payload->'stages') s
  cross join lateral jsonb_to_recordset(s->'matches') r(match_key text,round_no integer,group_no integer,
    team_a_id uuid,team_b_id uuid,court_no integer,scheduled_at timestamptz,exact_time boolean,conditional boolean,match_no integer);
  update public.tournaments set schedule_revision=77 where id=pg_temp.id(event);
end;
$$;

create function pg_temp.add_team(event integer, n integer) returns void language sql as $$
  insert into public.teams(id,tournament_id,division_id,name,team_no)
  values (pg_temp.team(event,n),pg_temp.id(event),pg_temp.id(event+1),'Team '||n,n);
$$;

create function pg_temp.remove_team(event integer, n integer) returns void language sql as $$
  delete from public.teams where id=pg_temp.team(event,n);
$$;

create function pg_temp.slots(event integer, key text) returns jsonb language sql stable as $$
  select jsonb_build_array(team_a_id,team_b_id) from public.matches
  where stage_id=pg_temp.id(event+2) and match_key=key;
$$;

create function pg_temp.pair(event integer, a integer, b integer default null)
returns jsonb language sql immutable as $$
  select jsonb_build_array(pg_temp.team(event,a),pg_temp.team(event,b));
$$;

create function pg_temp.state(event integer) returns jsonb language sql stable as $$
  select jsonb_build_object('revision',pg_temp.rev(event),
    'matches',(select jsonb_agg(to_jsonb(m) order by stage_id,match_key) from public.matches m where tournament_id=pg_temp.id(event)),
    'draws',(select jsonb_agg(to_jsonb(d) order by stage_id,version) from public.stage_draws d where tournament_id=pg_temp.id(event)),
    'entries',(select jsonb_agg(to_jsonb(e) order by stage_id,team_id) from public.stage_entries e where tournament_id=pg_temp.id(event)),
    'audits',(select jsonb_agg(to_jsonb(a) order by id) from public.stage_draw_audits a where tournament_id=pg_temp.id(event)));
$$;

create function pg_temp.lineup(event integer) returns jsonb language sql stable as $$
  select jsonb_object_agg(s.stage_order||'/'||m.match_key, jsonb_build_array(a.team_no,b.team_no))
  from public.matches m join public.stages s on s.id=m.stage_id
  left join public.teams a on a.id=m.team_a_id left join public.teams b on b.id=m.team_b_id
  where m.tournament_id=pg_temp.id(event);
$$;

create function pg_temp.capture_plan(event integer) returns jsonb language sql as $$
  select jsonb_object_agg(r->>'match_key',jsonb_build_array(a.team_no,b.team_no))
  from jsonb_array_elements(pg_temp.plan(event)->'rows') r
  left join public.teams a on a.id=(r->>'new_a')::uuid
  left join public.teams b on b.id=(r->>'new_b')::uuid;
$$;

create function pg_temp.filled_as_planned(event integer) returns boolean language sql as $$
  select (pg_temp.plan(event)->>'ok')::boolean and not exists (
    select 1 from jsonb_array_elements(pg_temp.plan(event)->'rows') r
    where pg_temp.slots(event,r->>'match_key') is distinct from jsonb_build_array(r->'new_a',r->'new_b'));
$$;

create function pg_temp.score(event integer, key text) returns jsonb language sql as $$
  select pg_temp.request(format('select public.correct_match_score_v2(%L,%L)',pg_temp.id(event),
    jsonb_build_object('version',1,'target',jsonb_build_object('expected',
      jsonb_build_object('id',id,'tournament_id',tournament_id,'division_id',division_id,
        'stage_id',stage_id,'match_key',match_key,'team_a_id',team_a_id,'team_b_id',team_b_id,
        'status',status,'score_a',score_a,'score_b',score_b,'end_scores',end_scores,'actual_started_at',actual_started_at),
      'next',jsonb_build_object('status','done','score_a',13,'score_b',5,'end_scores',null)))))
  from public.matches where stage_id=pg_temp.id(event+2) and match_key=key;
$$;

create temporary table push_count as select count(*) n from public.push_outbox;
insert into auth.users(id,email) values (pg_temp.id(1),'fix614@fixture.invalid'), (pg_temp.id(2),'other614@fixture.invalid');
create temporary table initial_cases(label text, event integer, shape text);
insert into initial_cases values ('B1',1000,'gde28'),('B2',2000,'gde9'),('B3 SE',3000,'se5'),
  ('B3 DE',4000,'de5'),('B4',5000,'se6'),('B6',6000,'de8band');

select pg_temp.make(event,shape) from initial_cases order by event;
create temporary table initial_results as
select *,pg_temp.persist(event,pg_temp.payload(event,shape)) result from initial_cases order by event;
select is(result->>'ok','true',label||' creates the full scheduled fixture') from initial_results order by event;
select diag(label||' persist '||result::text) from initial_results where result->>'ok' is distinct from 'true';

select is(pg_temp.slots(1000,'gde:g'||g||':wb:r2:m1'),pg_temp.pair(1000,17+(g-5)*3),
  'B1 group '||g||' top seed advances to side A') from generate_series(5,8) g;
select is((select count(*)::integer from public.matches where stage_id=pg_temp.id(1002)
  and match_key ~ '^gde:g[5-8]:wb:r2:m1$' and court_no is not null and scheduled_at is not null),
  4,'B1 all four next matches have generated coordinates');
select is((select count(*)::integer from public.matches where stage_id=pg_temp.id(1002) and not pg_temp.opening(match_key)
  and match_key !~ '^gde:g[5-8]:wb:r2:m1$' and (team_a_id is not null or team_b_id is not null)),
  0,'B1 all other derived matches remain empty before results');
select is(pg_temp.slots(2000,'gde:g1:wb:r2:m2'),pg_temp.pair(2000,2,3),
  'B2 both bye winners meet in gde:g1:wb:r2:m2');
select is(pg_temp.slots(3000,'se:r2:m2'),pg_temp.pair(3000,2,3),'B3 single elimination fills both round-two slots');
select is(pg_temp.slots(4000,'de:wb:r2:m2'),pg_temp.pair(4000,2,3),'B3 double elimination fills both round-two slots');
select is(pg_temp.slots(5000,'se:r2:m2'),pg_temp.pair(5000,2),'B4 bronze bracket advances the bye team');
select is(pg_temp.slots(5000,'pl:p3-4'),pg_temp.pair(5000,null),'B4 bronze match waits for both semifinal losers');
select ok(pg_temp.filled_as_planned(event),label||' persisted slots equal the SQL plan before scoring')
  from initial_cases order by event;
select diag('oracle before-score '||shape||' '||pg_temp.capture_plan(event)::text) from initial_cases order by event;
select diag('stored before-score '||shape||' '||pg_temp.lineup(event)::text) from initial_cases order by event;

update public.tournaments set published_at=now() where id in (select pg_temp.id(event) from initial_cases);
create temporary table score_replies as
select c.label,c.event,m.match_key,pg_temp.score(c.event,m.match_key) result
from initial_cases c join public.matches m on m.stage_id=pg_temp.id(c.event+2)
where pg_temp.opening(m.match_key) and m.team_a_id is not null and m.team_b_id is not null
order by c.event,m.match_key;
select is(result->>'ok','true','B5 '||label||' records first-round '||match_key) from score_replies order by event,match_key;
select diag(label||' score '||match_key||' '||result::text) from score_replies where result->>'ok' is distinct from 'true';
select ok(pg_temp.filled_as_planned(event),'B5 '||label||' lineup equals the full SQL plan after all first-round scores')
  from initial_cases order by event;
select diag('stored after-first-round '||shape||' '||pg_temp.lineup(event)::text) from initial_cases order by event;
select diag('oracle after-first-round '||shape||' '||pg_temp.capture_plan(event)::text) from initial_cases order by event;

select is(pg_temp.slots(6000,'pl:de:p7-8'),pg_temp.pair(6000,null),'B6 waits for both band sources');
select is(pg_temp.score(6000,'de:lb:r1:m1')->>'ok','true','B6 records the first band source');
select is(pg_temp.slots(6000,'pl:de:p7-8'),pg_temp.pair(6000,null),'B6 partial source is still unresolved');
select is(pg_temp.score(6000,'de:lb:r1:m2')->>'ok','true','B6 records the second band source');
select ok((select team_a_id is not null and team_b_id is not null from public.matches
  where stage_id=pg_temp.id(6002) and match_key='pl:de:p7-8'),'B6 both slots resolve after the second band source');
select diag('stored band-resolved de8band '||pg_temp.lineup(6000)::text);
select diag('oracle band-resolved de8band '||pg_temp.capture_plan(6000)::text);

create function pg_temp.outcome(result jsonb) returns text language sql immutable as $$
  select coalesce(result->>'sqlstate',result->>'code',result->>'ok');
$$;

create function pg_temp.change_slot(payload jsonb, key text, field text, value jsonb)
returns jsonb language sql as $$
  select jsonb_set(payload,'{stages,0,matches}',jsonb_agg(
    case when r->>'match_key'=key then jsonb_set(r,array[field],value) else r end order by pos))
  from jsonb_array_elements(payload#>'{stages,0,matches}') with ordinality as matches(r,pos);
$$;

-- Repeat assignScheduleV2Numbers for fixtures with stored locks or scores.
create function pg_temp.renumber(event integer, payload jsonb) returns jsonb language sql stable as $$
  with fixed as (
    select stage_id,match_key,match_no from public.matches
    where tournament_id=pg_temp.id(event) and (schedule_locked or status='done')
  ), input as (
    select s,stage_pos,r,row_pos,(s->>'stage_id')::uuid stage_id
    from jsonb_array_elements(payload->'stages') with ordinality stages(s,stage_pos)
    cross join lateral jsonb_array_elements(s->'matches') with ordinality matches(r,row_pos)
  ), numbered as (
    select stage_pos,row_pos,
      coalesce(f.match_no,case when r->>'court_no' is not null and r->>'scheduled_at' is not null
        then coalesce((select max(match_no) from fixed),0) +
          count(*) filter (where f.stage_id is null and r->>'court_no' is not null and r->>'scheduled_at' is not null)
          over (order by (r->>'scheduled_at')::timestamptz,(r->>'court_no')::integer,
            stage_pos,(r->>'match_key') collate "C",i.stage_id) end) match_no
    from input i left join fixed f on f.stage_id=i.stage_id and f.match_key=i.r->>'match_key'
  ), stage_rows as (
    select stage_pos,s,jsonb_agg(jsonb_set(r,'{match_no}',coalesce(to_jsonb(match_no),'null'::jsonb)) order by row_pos) rows
    from input join numbered using (stage_pos,row_pos) group by stage_pos,s
  )
  select jsonb_set(payload,'{stages}',jsonb_agg(jsonb_set(s,'{matches}',rows) order by stage_pos)) from stage_rows;
$$;

create temporary table bye28 as select
  '{"gde:g5:wb:r2:m1":[17,null],"gde:g6:wb:r2:m1":[20,null],"gde:g7:wb:r2:m1":[23,null],"gde:g8:wb:r2:m1":[26,null]}'::jsonb slots;
create temporary table bye5 as select '{"se:r2:m1":[1,null],"se:r2:m2":[2,3]}'::jsonb slots;
create temporary table requests(label text primary key,event integer,payload jsonb);

select pg_temp.make(event,'gde28') from (values (7000),(8000)) cases(event);
select pg_temp.put(event,'gde28',slots) from (values (7000),(8000)) cases(event) cross join bye28;
select pg_temp.add_team(7000,29);
select pg_temp.remove_team(8000,28);
insert into requests values ('R1 28→29',7000,pg_temp.payload(7000,'gde29')),
  ('R1 28→27',8000,pg_temp.payload(8000,'gde27'));

select pg_temp.make(9000,'gde8');
select pg_temp.put(9000,'gde8');
select pg_temp.add_team(9000,9);
insert into requests values ('R2 8→9',9000,pg_temp.payload(9000,'gde9'));

select pg_temp.make(10000,'se5');
select pg_temp.put(10000,'se5',slots) from bye5;
select pg_temp.remove_team(10000,5);
insert into requests values ('R3 5→4',10000,pg_temp.payload(10000,'se4'));

select pg_temp.make(11000,'se4');
select pg_temp.put(11000,'se4');
select pg_temp.add_team(11000,5);
insert into requests values ('R4 4→5',11000,pg_temp.payload(11000,'se5'));

select pg_temp.make(12000,'gde28Pinned');
select pg_temp.put(12000,'gde28Pinned',slots) from bye28;
update public.matches set schedule_locked=true where stage_id=pg_temp.id(12002) and match_key='gde:g6:wb:r2:m1';
select pg_temp.add_team(12000,29);
insert into requests values ('L1 28→29',12000,pg_temp.payload(12000,'gde29Pinned'));

select pg_temp.make(13000,'se4');
select pg_temp.put(13000,'se4');
update public.matches set schedule_locked=true where stage_id=pg_temp.id(13002) and match_key='se:r1:m1';
insert into requests values ('L2',13000,pg_temp.change_slot(pg_temp.payload(13000,'se4'),'se:r1:m1','team_b_id','null'));

select pg_temp.make(14000,'se5');
select pg_temp.put(14000,'se5',slots) from bye5;
update public.matches set schedule_locked=true where stage_id=pg_temp.id(14002) and match_key='se:r2:m2';
insert into requests values ('L3',14000,pg_temp.change_slot(pg_temp.payload(14000,'se5'),'se:r2:m2','court_no','12'));

select pg_temp.make(15000,'se5');
select pg_temp.put(15000,'se5','{"se:r2:m1":[4,null]}');
update public.matches set schedule_locked=true where stage_id=pg_temp.id(15002) and match_key='se:r2:m1';
insert into requests values ('L4',15000,pg_temp.payload(15000,'se5'));

select pg_temp.make(event,'de5') from (values (16000),(17000)) cases(event);
select pg_temp.put(16000,'de5','{"de:lb:r2:m2":[4,null]}');
select pg_temp.put(17000,'de5','{"de:lb:r1:m1":[null,5],"de:lb:r2:m1":[5,null]}');
update public.matches set score_a=13,score_b=5,status='done' where stage_id=pg_temp.id(17002) and match_key='de:wb:r1:m2';
update public.matches set schedule_locked=true where (stage_id,match_key) in
  ((pg_temp.id(16002),'de:lb:r2:m2'),(pg_temp.id(17002),'de:lb:r2:m1'));
insert into requests values ('L5 pruned side',16000,pg_temp.payload(16000,'de5')),
  ('L5 real loser',17000,pg_temp.payload(17000,'de5'));

select pg_temp.make(18000,'gde28');
select pg_temp.put(18000,'gde28',slots) from bye28;
update public.tournaments set published_at=now() where id=pg_temp.id(18000);
insert into requests values ('G1',18000,pg_temp.payload(18000,'gde28'));

select pg_temp.make(event,'se5') from (values (19000),(20000),(21000)) cases(event);
select pg_temp.put(event,'se5',slots) from (values (19000),(20000),(21000)) cases(event) cross join bye5;
select pg_temp.add_team(event,6) from (values (19000),(20000)) cases(event);
update public.matches set score_a=13,score_b=5,status='done',schedule_locked=(stage_id=pg_temp.id(20002))
where stage_id in (pg_temp.id(19002),pg_temp.id(20002),pg_temp.id(21002)) and match_key='se:r2:m2';
insert into requests
select label,event,pg_temp.change_slot(pg_temp.change_slot(pg_temp.payload(event,'se6plain'),'se:r2:m2','court_no',to_jsonb(court_no)),
  'se:r2:m2','scheduled_at',to_jsonb(scheduled_at))
from (values ('G2',19000),('G2b',20000)) cases(label,event)
join public.matches m on m.stage_id=pg_temp.id(event+2) and m.match_key='se:r2:m2';
insert into requests values ('G3',21000,pg_temp.payload(21000,'se5'));

select pg_temp.make(22000,'gde9');
select pg_temp.put(22000,'gde9','{"gde:g1:wb:r2:m1":[1,null],"gde:g1:wb:r2:m2":[2,3]}');
update public.matches set score_a=13,score_b=5,status='done' where stage_id=pg_temp.id(22002) and match_key='gde:g1:wb:r2:m2';
insert into requests values ('G3b',22000,pg_temp.payload(22000,'gde9'));

select pg_temp.make(23000,'gde8');
select pg_temp.put(23000,'gde8','{"se:r1:m1":[1,5]}');
insert into requests values ('G4',23000,pg_temp.payload(23000,'gde8'));

select pg_temp.make(24000,'rr4');
select pg_temp.make(25000,'swiss5');
insert into requests values ('G5 RR',24000,pg_temp.payload(24000,'rr4')),
  ('G5 Swiss',25000,pg_temp.payload(25000,'swiss5'));

select pg_temp.make(26000,'se4');
select pg_temp.put(26000,'se4');
select is(pg_temp.outcome(pg_temp.persist(26000,pg_temp.payload(26000,'se4'),null,2)),
  'not_owner','G6 generation rejects non-owners');
select is(pg_temp.outcome(pg_temp.persist(26000,pg_temp.payload(26000,'se4'),pg_temp.rev(26000)-1)),
  'stale_revision','G6 generation rejects stale revisions');
update public.matches set score_a=1,score_b=0,status='playing'
  where stage_id=pg_temp.id(26002) and match_key='se:r1:m1';
insert into requests values ('G6 playing',26000,pg_temp.payload(26000,'se4'));

select pg_temp.make(27000,'se5');
select pg_temp.put(27000,'se5');
with candidate as (select pg_temp.payload(27000,'se5swapped') p)
select is(pg_temp.request(format('select public.adjust_stage_and_schedule_v1(%L,%L,%s,1,%L,%L,%L,%L)',
  pg_temp.id(27000),pg_temp.id(27002),pg_temp.rev(27000),'Test bye swap',p#>'{stages,0,draw_snapshot}',
  '{}'::uuid[],p))->>'ok','true','G7 authenticated manual adjustment succeeds') from candidate;
select is(pg_temp.slots(27000,'se:r2:m1'),pg_temp.pair(27000,2),'G7 adjusted bye advances the new team');

select pg_temp.make(28000,'se5');
select pg_temp.put(28000,'se5',slots) from bye5;
with candidate as (select pg_temp.payload(28000,'se5') p)
insert into requests select 'G9',28000,jsonb_set(p,'{stages,0,matches}',(
  select jsonb_agg(r order by pos) from jsonb_array_elements(p#>'{stages,0,matches}') with ordinality as matches(r,pos)
  where r->>'match_key'<>'se:r3:m1')) from candidate;

select pg_temp.make(29000,'se5');
select pg_temp.put(29000,'se5','{"se:r2:m1":[null,5]}');
insert into requests values ('G10b',29000,pg_temp.payload(29000,'se5'));

update requests set payload=pg_temp.renumber(event,payload)
where label in ('L1 28→29','G2','G2b','G3','G3b','G9');

create temporary table replies as
select *,null::jsonb state_before,null::jsonb result from requests;
update replies set state_before=pg_temp.state(event);
update replies set result=pg_temp.persist(event,payload);
select diag(label||' persist '||pg_temp.outcome(result)||' '||coalesce(result->>'message',''))
  from replies order by label;

select is(pg_temp.outcome(result),'true',label||' regeneration succeeds')
  from replies where label ~ '^(R[1-4]|L1|G3$|G4$|G5|G10b$)' order by label;
select is(pg_temp.slots(7000,'gde:g5:wb:r2:m1'),pg_temp.pair(7000,null),'R1 28→29 clears the former bye slot');
select is(pg_temp.slots(7000,'gde:g6:wb:r2:m1'),pg_temp.pair(7000,21),'R1 28→29 advances the new bye team');
select is(pg_temp.slots(8000,'gde:g4:wb:r2:m1'),pg_temp.pair(8000,13),'R1 28→27 adds the new bye slot');
select is(pg_temp.slots(8000,'gde:g5:wb:r2:m1'),pg_temp.pair(8000,16),'R1 28→27 replaces the prior bye team');
select is(pg_temp.slots(9000,'gde:g1:wb:r2:m2'),pg_temp.pair(9000,2,3),'R2 both new bye winners advance');
select is(pg_temp.slots(10000,'se:r2:m1'),pg_temp.pair(10000,null),'R3 clears the former bye team');
select is(pg_temp.slots(11000,'se:r2:m2'),pg_temp.pair(11000,2,3),'R4 advances both new bye winners');
select is(pg_temp.slots(12000,'gde:g6:wb:r2:m1'),pg_temp.pair(12000,21),'L1 locked next match has the new bye team');
select is((select jsonb_build_array(court_no,scheduled_at,schedule_locked) from public.matches
  where stage_id=pg_temp.id(12002) and match_key='gde:g6:wb:r2:m1'),
  jsonb_build_array(12,'2026-08-15 10:30+08'::timestamptz,true),'L1 retains the locked coordinates');

select is(pg_temp.outcome(result),'locked_match_changed',label||' preserves lock checks')
  from replies where label ~ '^(L[2-5]|G2b$)' order by label;
select is(pg_temp.outcome(result),'tournament_published','G1 generation rejects published events') from replies where label='G1';
select is(pg_temp.outcome(result),'22023','G2 rejects new derived teams in an unlocked match with scores') from replies where label='G2';
select is(pg_temp.outcome(result),'22023','G3b scored GDE row remains invalid at post-write graph validation') from replies where label='G3b';
select is(pg_temp.outcome(result),'playing_matches','G6 generation rejects an event with a playing match') from replies where label='G6 playing';
select is(pg_temp.outcome(result),'22023','G9 rejects unresolved graph after clearing old bye slots') from replies where label='G9';
select is(pg_temp.state(event),state_before,label||' leaves the full state unchanged')
  from replies where label ~ '^(L[2-5]|G1$|G2$|G2b$|G3b$|G6 playing$|G9$)' order by label;
select is((select jsonb_build_array(team_a_id,team_b_id,score_a,score_b,status) from public.matches
  where stage_id=pg_temp.id(21002) and match_key='se:r2:m2'),
  jsonb_build_array(pg_temp.team(21000,2),pg_temp.team(21000,3),13,5,'done'),
  'G3 retains the score and both unchanged derived participants');
select is((select jsonb_build_array(team_a_id,team_b_id) from public.matches
  where stage_id=pg_temp.id(23003) and match_key='se:r1:m1'),pg_temp.pair(23000,1,5),
  'G4 retains entered participants for the second stage');
select is(pg_temp.lineup(24000),'{"1/rr:g1:r1:m1":[1,4],"1/rr:g1:r1:m2":[2,3],"1/rr:g1:r2:m1":[1,3],"1/rr:g1:r2:m2":[4,2],"1/rr:g1:r3:m1":[1,2],"1/rr:g1:r3:m2":[3,4]}'::jsonb,
  'G5 round robin retains the generator lineup');
select is((select count(*)::integer from public.matches where stage_id=pg_temp.id(25002)
  and match_key like 'swiss:r2:%' and team_a_id is null and team_b_id is null),2,
  'G5 Swiss forwards no participant to pending round two');
select is(pg_temp.slots(29000,'se:r2:m1'),pg_temp.pair(29000,1,5),
  'G10b preserves the manually occupied B while filling A');
select is((select count(*) from public.push_outbox),(select n from push_count),'G8 no push entries created');
select diag('stored regeneration '||label||' '||pg_temp.lineup(event)::text) from replies order by label;

-- The idempotency assertion is meaningful only on a build that prefilled the draw.
create temporary table r5 as
select pg_temp.lineup(9000) lineup,
  pg_temp.slots(9000,'gde:g1:wb:r2:m2')=pg_temp.pair(9000,2,3) eligible;
select skip('R5 only runs after a patched write',2) from r5 where not eligible;
create temporary table r5_replies as
select lineup,pg_temp.persist(9000,pg_temp.payload(9000,'gde9')) result from r5 where eligible;
select is(result->>'ok','true','R5 regenerates an unchanged prefilled draw') from r5_replies;
select is(pg_temp.lineup(9000),lineup,'R5 preserves each participant in the prefilled draw') from r5_replies;

select pg_temp.make(30000,'gde28');
select pg_temp.put(30000,'gde28',slots) from bye28;
create temporary table legacy_before as select pg_temp.state(30000) state;
create temporary table legacy as
select name,pg_temp.request(format('select public.%I(%L,%s,%L)',name,pg_temp.id(30000),
  pg_temp.rev(30000),case when name='persist_tournament_schedule'
    then pg_temp.payload(30000,'gde28') - 'division_ids' - 'renumber' else pg_temp.payload(30000,'gde28') end)) result
from (values ('persist_division_schedules_v1'),('persist_tournament_schedule')) calls(name);
select diag('legacy '||name||' '||result::text) from legacy order by name;
select ok(result->>'ok' is distinct from 'true',name||' fails closed on a prefilled draft') from legacy order by name;
select is(pg_temp.state(30000),state,'legacy entries leave the prefilled draft unchanged') from legacy_before;

select * from finish();
rollback;
